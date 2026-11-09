/**
 * Audit domain registry.
 *
 * A domain is a specialty, not a file. The routing matrix decides where each
 * specialty applies by path, framework and module; a domain is never run over
 * the whole repository just because it exists. Each entry carries the focus a
 * prompt needs and the deterministic findings that already belong to it, so an
 * agent receives judgement work and not a second linter.
 *
 * Path rules are repository-relative posix patterns. They are deliberately
 * narrow: `ui-ux` does not match a migration, and `api-db` does not match a
 * stylesheet. `code-quality` is the only domain that applies to every source
 * file; that is a judgement pass over logic, not a style pass.
 */

export const AUDIT_DOMAINS = [
  "security",
  "api-db",
  "devops",
  "ui-ux",
  "design",
  "a11y",
  "perf",
  "deps",
  "code-quality",
  "legal",
  "docs-config",
  "rise",
  "mcp",
] as const

export type AuditDomainId = (typeof AUDIT_DOMAINS)[number]

export interface AuditDomain {
  id: AuditDomainId
  title: string
  /** Path patterns that make the domain applicable. */
  paths: readonly RegExp[]
  /** Only apply when the containing module has at least one detected stack. */
  requiresStack?: boolean
  /** What the agent must look for; judgement, not linter rules. */
  focus: readonly string[]
}

const SOURCE =
  /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs|svelte|vue|astro|py|go|rs|rb|php|java|kt|kts|cs|swift|dart|ex|exs)$/i
const UI_SOURCE = /\.(?:svelte|vue|tsx|jsx|astro)$/i

export const DOMAIN_REGISTRY: Readonly<Record<AuditDomainId, AuditDomain>> = {
  security: {
    id: "security",
    title: "Security",
    paths: [
      /(^|\/)(?:auth|session|sessions|permission|permissions|security|crypto|secrets|oauth|jwt|login|logout|admin)(?:\/|\.|-)/i,
      /(^|\/)(?:api|server|routes\/api|handlers)\//i,
      /(^|\/)(?:server|api|handlers?)\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i,
      /(^|\/)middleware\./i,
      /(^|\/)(?:Dockerfile|docker-compose[^/]*|compose\.ya?ml)$/i,
      /^\.github\/workflows\//i,
      /(^|\/)(?:config|settings|permissions)(?:\/|\.)/i,
      /\.(?:pem|key|p12|pfx)$/i,
    ],
    focus: [
      "authorization bypass, missing ownership/tenant check, IDOR",
      "trust-boundary validation: request body, query, headers, IPC, tool args",
      "secret handling: logging, defaults, client exposure, timing-unsafe comparison",
      "CSRF/state-changing GET, open redirect, SSRF, path traversal",
    ],
  },
  "api-db": {
    id: "api-db",
    title: "API and data",
    paths: [
      /(^|\/)(?:api|routes|handlers|server|controllers|db|database|migrations|repositories|repos|schema|models|sql|orm)(?:\/|\.|-)/i,
      /\.(?:sql|prisma)$/i,
    ],
    focus: [
      "transaction boundaries: a multi-write operation without a transaction",
      "N+1 queries and unbounded result sets",
      "migration reversibility and schema/code drift",
      "mass assignment and response over-exposure",
    ],
  },
  devops: {
    id: "devops",
    title: "DevOps and infrastructure",
    paths: [
      /(^|\/)(?:Dockerfile|docker-compose[^/]*|compose\.ya?ml|traefik|nginx|Caddyfile|Jenkinsfile)(?:\/|\.|$)/i,
      /^\.github\/workflows\//i,
      /(^|\/)(?:ansible|playbooks|roles|group_vars|host_vars|terraform|k8s|kubernetes|helm|charts|deploy|deployment)(?:\/|\.)/i,
      /\.(?:tf|tfvars|service|timer|socket|conf)$/i,
    ],
    focus: [
      "privileged container, root user, writable root filesystem",
      "unpinned image/action, missing healthcheck or resource limit",
      "TLS/proxy headers, rate limits, admin exposure",
      "secret injection through env or args instead of a secret store",
    ],
  },
  "ui-ux": {
    id: "ui-ux",
    title: "UI and UX",
    paths: [/(^|\/)(?:components|ui|views|pages|screens|layouts|routes|app)\//i, UI_SOURCE],
    requiresStack: true,
    focus: [
      "state that can diverge from the server or from another view",
      "loading/empty/error paths that render a misleading success",
      "destructive action without confirmation or undo",
      "keyboard and focus flow across a modal/route change",
    ],
  },
  design: {
    id: "design",
    title: "Design system",
    paths: [
      /(^|\/)(?:styles|theme|themes|tokens|design|assets\/icons|components)\//i,
      /\.(?:css|scss|sass|less)$/i,
    ],
    focus: [
      "hardcoded color/spacing/type outside the token set",
      "inconsistent component state styling (hover/focus/disabled)",
      "dark/light theme parity",
      "layout that breaks at the narrowest supported width",
    ],
  },
  a11y: {
    id: "a11y",
    title: "Accessibility",
    paths: [/(^|\/)(?:components|ui|views|pages|screens|layouts|routes|app)\//i, UI_SOURCE],
    requiresStack: true,
    focus: [
      "control without an accessible name or role",
      "focus trap/escape in dialogs, skip link, heading order",
      "contrast and non-color-only state",
      "keyboard-only reachability of every action",
    ],
  },
  perf: {
    id: "perf",
    title: "Performance",
    paths: [
      /(^|\/)(?:server|api|db|query|queries|worker|workers|queue|stream|cache|indexing|search|sync)(?:\/|\.|-)/i,
      /(^|\/)(?:components|pages|routes)\//i,
    ],
    focus: [
      "work repeated per item instead of once per request",
      "unbounded concurrency, retry storm, cache key that cannot hit",
      "synchronous I/O on a request or render path",
      "payload size or query count that grows with the dataset",
    ],
  },
  deps: {
    id: "deps",
    title: "Dependencies and supply chain",
    paths: [
      /(^|\/)(?:package\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Gemfile|Gemfile\.lock|composer\.json|composer\.lock|pom\.xml|[^/]+\.csproj)$/i,
    ],
    focus: [
      "unpinned or floating dependency used at a trust boundary",
      "duplicate major versions of one library",
      "a dependency that duplicates a standard-library capability",
      "lockfile and manifest drift",
    ],
  },
  "code-quality": {
    id: "code-quality",
    title: "Code quality",
    paths: [SOURCE],
    focus: [
      "dead branch, unreachable code, duplicated logic",
      "error swallowed or converted into a false success",
      "boundary/ownership violation between modules",
      "a comment that states the opposite of the code",
    ],
  },
  legal: {
    id: "legal",
    title: "Legal and 152-ФЗ",
    paths: [
      /(^|\/)(?:legal|privacy|consent|gdpr|personal-data|policy|terms|forms|signup|register)(?:\/|\.|-)/i,
      /^docs\/legal\//i,
    ],
    focus: [
      "personal data collected without specific consent",
      "retention or deletion promise not implemented",
      "PII in logs, analytics or error reports",
      "data localization: foreign storage/telemetry without a stated basis",
    ],
  },
  "docs-config": {
    id: "docs-config",
    title: "Docs and configuration",
    paths: [
      /^docs\//i,
      /(^|\/)(?:i18n|locales|translations)(?:\/|\.)/i,
      /(^|\/)(?:tsconfig|jsconfig)[^/]*\.json$/i,
      /(^|\/)[^/]*\.config\.(?:ts|js|mjs|cjs)$/i,
      /(^|\/)(?:\.env[^/]*|\.gitignore|\.dockerignore|README[^/]*|AGENTS\.md|CLAUDE\.md)$/i,
      /(^|\/)[^/]+\.(?:ya?ml|toml|ini)$/i,
    ],
    focus: [
      "documented behavior that the code no longer implements",
      "config default that contradicts the documented default",
      "missing/renamed i18n key",
      "README/AGENTS instruction that is impossible to follow",
    ],
  },
  rise: {
    id: "rise",
    title: "RISE architecture",
    paths: [/^(?:packages|apps|src|lib|internal)\//i],
    focus: [
      "responsibility leak between layers (UI touching storage, domain importing transport)",
      "a second implementation of one contract",
      "growth that contradicts the module's stated boundary",
      "abstraction introduced without a second caller",
    ],
  },
  mcp: {
    id: "mcp",
    title: "MCP and tool hygiene",
    paths: [
      /(^|\/)(?:mcp|tools?)\//i,
      /(^|\/)[^/]*mcp[^/]*\.(?:ts|js|py)$/i,
    ],
    focus: [
      "tool schema that accepts more than the handler validates",
      "side-effecting tool without an explicit confirmation or dry run",
      "resource leak: spawned process, listener, socket without cleanup",
      "tool description that promises behavior the handler does not implement",
    ],
  },
}

/** Domains whose path rules match one repository-relative path. */
export function domainsForPath(path: string, hasStack: boolean): AuditDomainId[] {
  const out: AuditDomainId[] = []
  for (const domain of Object.values(DOMAIN_REGISTRY)) {
    if (domain.requiresStack && !hasStack) continue
    if (domain.paths.some((pattern) => pattern.test(path))) out.push(domain.id)
  }
  return out
}

/** Deterministic domain prompt block; shared by every cell of that domain. */
export function renderDomainPrompt(domain: AuditDomain): string {
  const lines = [`## Domain focus (${domain.id} — ${domain.title})`, ""]
  lines.push(
    "You are the specialist for this domain. Report only defects inside it; a defect that belongs to another domain will be found by that specialist.",
    "",
  )
  for (const item of domain.focus) lines.push(`- ${item}`)
  lines.push("")
  return lines.join("\n")
}
