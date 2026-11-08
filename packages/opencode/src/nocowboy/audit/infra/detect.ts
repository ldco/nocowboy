/**
 * DevOps tool detection.
 *
 * The domain cannot assume a stack: it finds what the repository actually uses
 * from manifests, file names, paths and config content. Detection is separate
 * from analysis so a tool with no adapter is still discovered and reported as
 * `unchecked` instead of disappearing.
 *
 * A detector is deliberately narrow. A file-name match proves a tool; a content
 * marker is used only for the formats whose names are generic (`*.conf`,
 * `*.yml`). Detection false positives are still wrong — they would hide a real
 * gap behind an "unchecked" line — so every content rule requires a structural
 * marker, not a single word.
 */

import { baseName, extensionOf, normalizePath } from "../contract/domain/source"
import { INFRA_EXTENSIONS, INFRA_FILE_NAMES } from "../capability"
import type { InfraCategory, InfraFile, DetectedInfraTool } from "./types"

const YAML_EXTENSIONS: ReadonlySet<string> = new Set(["yml", "yaml"])
const MANIFEST_NAMES: ReadonlySet<string> = new Set([
  "package.json",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
  "composer.json",
  "Gemfile",
])

function isYaml(path: string): boolean {
  return YAML_EXTENSIONS.has(extensionOf(path))
}

function isManifest(path: string): boolean {
  return MANIFEST_NAMES.has(baseName(path))
}

function pathHas(path: string, pattern: RegExp): boolean {
  return pattern.test(normalizePath(path))
}

export function isDockerfilePath(path: string): boolean {
  const base = baseName(path)
  return base === "Dockerfile" || base.startsWith("Dockerfile.") || base.endsWith(".dockerfile") || base.endsWith(".Dockerfile")
}

export function isComposePath(path: string): boolean {
  const base = baseName(path)
  return (
    base === "docker-compose.yml" ||
    base === "docker-compose.yaml" ||
    base === "compose.yml" ||
    base === "compose.yaml" ||
    base === "docker-compose.override.yml" ||
    base === "docker-compose.override.yaml"
  )
}

export function isDockerignorePath(path: string): boolean {
  return baseName(path) === ".dockerignore"
}

export function isKubernetesFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  if (base === "Chart.yaml" || /^kustomization\.(?:ya?ml)$/.test(base)) return true
  return isYaml(file.path) && /^\s*apiVersion\s*:/m.test(file.source) && /^\s*kind\s*:/m.test(file.source)
}

export function isHelmFile(file: InfraFile): boolean {
  return baseName(file.path) === "Chart.yaml"
}

export function isKustomizeFile(file: InfraFile): boolean {
  return /^kustomization\.(?:ya?ml)$/.test(baseName(file.path))
}

export function isNginxFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  if (base === "nginx.conf" || base.endsWith(".nginx.conf")) return true
  if (extensionOf(file.path) !== "conf") return false
  return /\bserver\s*\{/.test(file.source) && /\blisten\s+/.test(file.source) && /\b(?:proxy_pass|root|index)\b/.test(file.source)
}

export function isTraefikFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  if (base === "traefik.yml" || base === "traefik.yaml" || base === "traefik.toml") return true
  const source = file.source
  if (/^\s*entryPoints\s*:/m.test(source) && /^\s*providers\s*:/m.test(source)) return true
  if (isYaml(file.path) && /^\s*http\s*:/m.test(source) && /^\s*routers\s*:/m.test(source)) return true
  return /traefik\.enable\s*[:=]/.test(source)
}

export function isCaddyFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  return base === "Caddyfile" || base.startsWith("Caddyfile.")
}

export function isEnvoyFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  if (base === "envoy.yml" || base === "envoy.yaml") return true
  return isYaml(file.path) && /^\s*static_resources\s*:/m.test(file.source) && /^\s*listeners\s*:/m.test(file.source)
}

export function isHaproxyFile(file: InfraFile): boolean {
  if (baseName(file.path) === "haproxy.cfg") return true
  if (extensionOf(file.path) !== "cfg") return false
  return /\bfrontend\s+\w+/.test(file.source) && /\bbackend\s+\w+/.test(file.source) && /\bbind\s+/.test(file.source)
}

export function isGithubWorkflowPath(path: string): boolean {
  return pathHas(path, /^\.github\/workflows\/.+\.ya?ml$/)
}

export function isGitlabCiPath(path: string): boolean {
  return baseName(path) === ".gitlab-ci.yml"
}

export function isJenkinsPath(path: string): boolean {
  return baseName(path) === "Jenkinsfile"
}

export function isDronePath(path: string): boolean {
  return baseName(path) === ".drone.yml" || baseName(path) === ".drone.yaml"
}

export function isWoodpeckerPath(path: string): boolean {
  const base = baseName(path)
  if (base === ".woodpecker.yml" || base === ".woodpecker.yaml") return true
  return pathHas(path, /^\.woodpecker\/.+\.ya?ml$/)
}

export function isCiFile(file: InfraFile): boolean {
  return (
    isGithubWorkflowPath(file.path) ||
    isGitlabCiPath(file.path) ||
    isJenkinsPath(file.path) ||
    isDronePath(file.path) ||
    isWoodpeckerPath(file.path)
  )
}

export function isTerraformPath(path: string): boolean {
  const extension = extensionOf(path)
  return extension === "tf" || extension === "tfvars"
}

export function isAnsibleFile(file: InfraFile): boolean {
  const base = baseName(file.path)
  if (base === "ansible.cfg" || /^playbook.*\.ya?ml$/.test(base)) return true
  if (pathHas(file.path, /\/(?:roles|group_vars|host_vars)\//)) return true
  return isYaml(file.path) && /^\s*hosts\s*:/m.test(file.source) && /^\s*tasks\s*:/m.test(file.source)
}

export function isSystemdPath(path: string): boolean {
  const extension = extensionOf(path)
  return extension === "service" || extension === "timer" || extension === "socket"
}

function isSupervisorFile(file: InfraFile): boolean {
  return baseName(file.path) === "supervisord.conf" || /^\s*\[program:/m.test(file.source)
}

export function isCronFile(file: InfraFile): boolean {
  if (baseName(file.path) === "crontab" || extensionOf(file.path) === "cron") return true
  return pathHas(file.path, /(?:^|\/)cron\.d\//)
}

/** A manifest that lists a dependency matching `pattern`. */
function manifestHas(file: InfraFile, pattern: RegExp): boolean {
  return isManifest(file.path) && pattern.test(file.source)
}

/** A compose file whose service image matches `pattern`. */
function composeImage(file: InfraFile, pattern: RegExp): boolean {
  if (!isComposePath(file.path)) return false
  // Allow a registry/repository prefix (`bitnami/postgresql`) and require the
  // image name to end at a tag, digest or delimiter so `mongo-express` is not
  // mistaken for `mongo`.
  return new RegExp(`image:\\s*["']?(?:[A-Za-z0-9_.-]+/)*${pattern.source}(?=[:@\\s"']|$)`, "i").test(file.source)
}

interface InfraToolDefinition {
  id: string
  title: string
  category: InfraCategory
  adapter?: string
  matchFile?: (file: InfraFile) => boolean
  matchDependency?: (file: InfraFile) => boolean
}

const POSTGRES_DEP = /(?:^|["'\s])(?:pg|postgres|postgresql|psycopg2?)(?:["'\s]|$)/m
const MYSQL_DEP = /(?:^|["'\s])(?:mysql2?|mariadb)(?:["'\s]|$)/m
const REDIS_DEP = /(?:^|["'\s])(?:redis|ioredis)(?:["'\s]|$)/m
const MONGO_DEP = /(?:^|["'\s])(?:mongodb|mongoose)(?:["'\s]|$)/m
const KAFKA_DEP = /(?:^|["'\s])(?:kafkajs|kafka-node)(?:["'\s]|$)/m
const RABBIT_DEP = /(?:^|["'\s])(?:amqplib|amqp-connection-manager)(?:["'\s]|$)/m
const S3_DEP = /(?:^|["'\s])(?:@aws-sdk\/client-s3|aws-sdk|minio)(?:["'\s]|$)/m

export function isPostgresFile(file: InfraFile): boolean {
  return /^postgresql\.conf$|^pg_hba\.conf$/.test(baseName(file.path)) || composeImage(file, /(?:postgres|postgis|timescale)/i)
}

export function isMysqlFile(file: InfraFile): boolean {
  return baseName(file.path) === "my.cnf" || composeImage(file, /(?:mysql|mariadb)/i)
}

export function isRedisFile(file: InfraFile): boolean {
  return baseName(file.path) === "redis.conf" || composeImage(file, /(?:redis|valkey)/i)
}

export function isPrometheusFile(file: InfraFile): boolean {
  return /^prometheus\.ya?ml$/.test(baseName(file.path)) || /^\s*scrape_configs\s*:/m.test(file.source)
}

export function isOtelFile(file: InfraFile): boolean {
  return (
    /^(?:otel|opentelemetry)[^/]*\.(?:ya?ml|json)$/i.test(baseName(file.path)) ||
    (isYaml(file.path) && /^\s*receivers\s*:/m.test(file.source) && /^\s*exporters\s*:/m.test(file.source) && /^\s*service\s*:/m.test(file.source))
  )
}

export function isVaultFile(file: InfraFile): boolean {
  return (
    /^vault\.(?:hcl|json)$/.test(baseName(file.path)) ||
    (/^storage\s+"/m.test(file.source) && /^listener\s+"/m.test(file.source)) ||
    composeImage(file, /vault/i)
  )
}

export function isSopsFile(file: InfraFile): boolean {
  const path = normalizePath(file.path)
  return (
    /^\.sops\.ya?ml$/.test(baseName(file.path)) ||
    /(?:^|\/)secrets\/.+\.(?:ya?ml|json|env)$/.test(path) ||
    (/^\s*sops\s*:/m.test(file.source) && /(?:mac:|lastmodified:)/m.test(file.source))
  )
}

export function isCloudflareFile(file: InfraFile): boolean {
  return /^wrangler\.(?:toml|json|jsonc)$/.test(baseName(file.path)) || composeImage(file, /cloudflared/i)
}

export function isS3File(file: InfraFile): boolean {
  if (composeImage(file, /minio/i)) return true
  if (/^(?:bucket-policy|s3-policy|minio)[^/]*\.(?:json|ya?ml|conf)$/i.test(baseName(file.path))) return true
  return /^\s*"Principal"\s*:\s*"\*"/m.test(file.source) && /"s3:/.test(file.source)
}

/** The shipped tool catalog. Adapter ids bind a tool to the code that reads it. */
export const INFRA_TOOLS: readonly InfraToolDefinition[] = [
  // containers
  { id: "docker", title: "Docker", category: "containers", adapter: "docker", matchFile: (file) => isDockerfilePath(file.path) },
  { id: "compose", title: "Docker Compose", category: "containers", adapter: "docker", matchFile: (file) => isComposePath(file.path) },
  // orchestration
  { id: "kubernetes", title: "Kubernetes", category: "orchestration", adapter: "kubernetes", matchFile: isKubernetesFile },
  { id: "helm", title: "Helm", category: "orchestration", adapter: "kubernetes", matchFile: isHelmFile },
  { id: "kustomize", title: "Kustomize", category: "orchestration", adapter: "kubernetes", matchFile: isKustomizeFile },
  // edge / proxy
  { id: "nginx", title: "nginx", category: "edge", adapter: "nginx", matchFile: isNginxFile },
  { id: "traefik", title: "Traefik", category: "edge", adapter: "traefik", matchFile: isTraefikFile },
  { id: "caddy", title: "Caddy", category: "edge", adapter: "caddy", matchFile: isCaddyFile },
  { id: "envoy", title: "Envoy", category: "edge", adapter: "envoy", matchFile: isEnvoyFile },
  { id: "haproxy", title: "HAProxy", category: "edge", adapter: "haproxy", matchFile: isHaproxyFile },
  // IaC
  { id: "terraform", title: "Terraform", category: "iac", adapter: "terraform", matchFile: (file) => isTerraformPath(file.path) },
  { id: "pulumi", title: "Pulumi", category: "iac", matchFile: (file) => /^Pulumi\.(?:ya?ml)$/.test(baseName(file.path)) },
  { id: "ansible", title: "Ansible", category: "iac", adapter: "ansible", matchFile: isAnsibleFile },
  {
    id: "cloudformation",
    title: "CloudFormation",
    category: "iac",
    matchFile: (file) => (isYaml(file.path) || extensionOf(file.path) === "json") && /AWSTemplateFormatVersion/.test(file.source),
  },
  // CI/CD
  { id: "github-actions", title: "GitHub Actions", category: "ci", adapter: "ci", matchFile: (file) => isGithubWorkflowPath(file.path) },
  { id: "gitlab-ci", title: "GitLab CI", category: "ci", adapter: "ci", matchFile: (file) => isGitlabCiPath(file.path) },
  { id: "jenkins", title: "Jenkins", category: "ci", adapter: "ci", matchFile: (file) => isJenkinsPath(file.path) },
  { id: "drone", title: "Drone", category: "ci", adapter: "ci", matchFile: (file) => isDronePath(file.path) },
  { id: "woodpecker", title: "Woodpecker", category: "ci", adapter: "ci", matchFile: (file) => isWoodpeckerPath(file.path) },
  // runtime
  { id: "systemd", title: "systemd", category: "runtime", adapter: "systemd", matchFile: (file) => isSystemdPath(file.path) },
  { id: "supervisor", title: "supervisor", category: "runtime", matchFile: isSupervisorFile },
  { id: "cron", title: "cron", category: "runtime", matchFile: isCronFile },
  // data stores
  {
    id: "postgres",
    title: "PostgreSQL",
    category: "datastore",
    adapter: "postgres",
    matchFile: isPostgresFile,
    matchDependency: (file) => manifestHas(file, POSTGRES_DEP),
  },
  {
    id: "mysql",
    title: "MySQL / MariaDB",
    category: "datastore",
    adapter: "mysql",
    matchFile: isMysqlFile,
    matchDependency: (file) => manifestHas(file, MYSQL_DEP),
  },
  {
    id: "redis",
    title: "Redis",
    category: "datastore",
    adapter: "redis",
    matchFile: isRedisFile,
    matchDependency: (file) => manifestHas(file, REDIS_DEP),
  },
  {
    id: "mongo",
    title: "MongoDB",
    category: "datastore",
    matchFile: (file) => baseName(file.path) === "mongod.conf" || composeImage(file, /mongo/i),
    matchDependency: (file) => manifestHas(file, MONGO_DEP),
  },
  {
    id: "kafka",
    title: "Kafka",
    category: "datastore",
    matchFile: (file) => composeImage(file, /(?:kafka|confluent)/i),
    matchDependency: (file) => manifestHas(file, KAFKA_DEP),
  },
  {
    id: "rabbitmq",
    title: "RabbitMQ",
    category: "datastore",
    matchFile: (file) => composeImage(file, /rabbitmq/i),
    matchDependency: (file) => manifestHas(file, RABBIT_DEP),
  },
  // observability
  {
    id: "prometheus",
    title: "Prometheus",
    category: "observability",
    adapter: "prometheus",
    matchFile: isPrometheusFile,
  },
  {
    id: "grafana",
    title: "Grafana",
    category: "observability",
    matchFile: (file) => /grafana\/provisioning/.test(normalizePath(file.path)) || baseName(file.path) === "grafana.ini" || composeImage(file, /grafana/i),
  },
  {
    id: "loki",
    title: "Loki",
    category: "observability",
    matchFile: (file) => (/^loki.*\.ya?ml$/i.test(baseName(file.path)) && /^\s*schema_config\s*:/m.test(file.source)) || /^\s*schema_config\s*:/m.test(file.source),
  },
  {
    id: "otel",
    title: "OpenTelemetry Collector",
    category: "observability",
    adapter: "otel",
    matchFile: isOtelFile,
  },
  // secrets
  {
    id: "vault",
    title: "HashiCorp Vault",
    category: "secrets",
    adapter: "vault",
    matchFile: isVaultFile,
  },
  {
    id: "sops",
    title: "SOPS",
    category: "secrets",
    adapter: "sops",
    matchFile: isSopsFile,
  },
  {
    id: "sealed-secrets",
    title: "Sealed Secrets",
    category: "secrets",
    matchFile: (file) => /^\s*kind:\s*SealedSecret\s*$/m.test(file.source),
  },
  // cloud / edge
  {
    id: "cloudflare",
    title: "Cloudflare",
    category: "cloud",
    adapter: "cloudflare",
    matchFile: isCloudflareFile,
  },
  {
    id: "s3",
    title: "S3 / MinIO",
    category: "cloud",
    adapter: "s3",
    matchFile: isS3File,
    matchDependency: (file) => manifestHas(file, S3_DEP),
  },
  {
    id: "cdn",
    title: "CDN",
    category: "cloud",
    matchFile: (file) => /^(?:fastly\.toml|cloudfront\.ya?ml|cdn\.json)$/.test(baseName(file.path)) || /CloudFront\s+distribution/i.test(file.source),
  },
]

/**
 * Detect every tool the file set proves. Detection covers dependencies in
 * package manifests as well as files, so a Postgres client with no compose
 * file still produces an `unchecked` data-store entry.
 */
export function detectInfraTools(files: readonly InfraFile[]): DetectedInfraTool[] {
  const detected: DetectedInfraTool[] = []
  for (const tool of INFRA_TOOLS) {
    const matched = new Set<string>()
    for (const file of files) {
      if (tool.matchFile?.(file) || tool.matchDependency?.(file)) matched.add(normalizePath(file.path))
    }
    if (matched.size === 0) continue
    detected.push({
      id: tool.id,
      title: tool.title,
      category: tool.category,
      ...(tool.adapter ? { adapter: tool.adapter } : {}),
      files: [...matched].sort(),
    })
  }
  return detected.sort((left, right) => left.id.localeCompare(right.id))
}

/** True when the path is a file the devops domain is responsible for. */
export function isInfraPath(path: string): boolean {
  const base = baseName(path)
  if (INFRA_FILE_NAMES.has(base)) return true
  if (INFRA_EXTENSIONS.has(extensionOf(path))) return true
  return (
    isGithubWorkflowPath(path) ||
    isGitlabCiPath(path) ||
    isJenkinsPath(path) ||
    isDronePath(path) ||
    isWoodpeckerPath(path) ||
    isTerraformPath(path) ||
    isSystemdPath(path) ||
    /(?:^|\/)cron\.d\//.test(normalizePath(path))
  )
}

/** Basenames that must be read as text even though they have no extension. */
export const INFRA_TEXT_BASENAMES: readonly string[] = ["Dockerfile", ".dockerignore", "Jenkinsfile", "Caddyfile", "crontab", "haproxy.cfg"]
