/**
 * Registry descriptors and public surface for the non-code asset scope.
 *
 * The rule ids are stable: each one names the asset domain and the defect, not
 * the implementation. None of them is `blocking`; the detectors emit
 * `hypothesis` findings, so they widen the audit scope without adding a gate.
 */

import type { FindingDetector } from "../../finding"

interface AssetRuleDescriptor {
  language: string
  id: string
  version: string
  scope: string
  detector: FindingDetector
  autofixable: boolean
}

const VERSION = "1.0.0"

function rule(language: string, id: string, scope: string): AssetRuleDescriptor {
  return { language, id, version: VERSION, scope, detector: "deterministic", autofixable: false }
}

const CSS = "**/*.{css,scss,sass,less}"
const HTML = "**/*.{html,htm}"
const JSON = "**/*.{json,jsonc,json5}"
const YAML = "**/*.{yml,yaml}"
const TOML = "**/*.toml"
const MARKDOWN = "**/*.{md,markdown,mdx}"
const SQL = "**/*.sql"
const INFRA =
  "Dockerfile, compose, Kubernetes/Helm, nginx/traefik/Caddy/Envoy/HAProxy, Terraform/Ansible, systemd, observability config"
const MANIFEST =
  "next/svelte/nuxt/vite/astro/remix config, pyproject.toml, go.mod, Cargo.toml, pom.xml, composer.json, Gemfile, *.csproj, build.gradle"

export const ASSET_RULES: readonly AssetRuleDescriptor[] = [
  rule("css", "asset/css-hardcoded-color", CSS),
  rule("css", "asset/css-magic-spacing", CSS),
  rule("css", "asset/css-important", CSS),
  rule("css", "asset/css-z-index", CSS),
  rule("css", "asset/css-unused-selector", CSS),
  rule("css", "asset/css-unused-token", CSS),
  rule("css", "asset/css-undefined-token", CSS),
  rule("html", "asset/html-image-alt", HTML),
  rule("html", "asset/html-form-label", HTML),
  rule("html", "asset/html-inline-handler", HTML),
  rule("html", "asset/html-lang", HTML),
  rule("json", "asset/json-secret", JSON),
  rule("json", "asset/json-duplicate-key", JSON),
  rule("json", "asset/json-package-script", JSON),
  rule("yaml", "asset/yaml-secret", YAML),
  rule("yaml", "asset/yaml-duplicate-key", YAML),
  rule("yaml", "asset/ci-permissions", ".github/workflows/*.{yml,yaml}"),
  rule("toml", "asset/toml-secret", TOML),
  rule("toml", "asset/toml-duplicate-key", TOML),
  rule("markdown", "asset/markdown-broken-link", MARKDOWN),
  rule("markdown", "asset/markdown-stale-reference", MARKDOWN),
  rule("sql", "asset/sql-destructive-statement", SQL),
  rule("sql", "asset/sql-missing-index", SQL),
  rule("sql", "asset/sql-table-without-primary-key", SQL),
  rule("infra", "asset/infra-base-image-unpinned", "Dockerfile, *.dockerfile"),
  rule("infra", "asset/infra-container-root", "Dockerfile, *.dockerfile"),
  rule("infra", "asset/infra-compose-privileged", "docker-compose*.{yml,yaml}, compose.{yml,yaml}"),
  rule("infra", "asset/infra-compose-host-network", "docker-compose*.{yml,yaml}, compose.{yml,yaml}"),
  rule("infra", "asset/infra-compose-unpinned-image", "docker-compose*.{yml,yaml}, compose.{yml,yaml}"),
  rule("infra", "asset/infra-kubernetes-privileged", "k8s/**, kubernetes/**, charts/**, helm/**"),
  rule("infra", "asset/infra-kubernetes-run-as-root", "k8s/**, kubernetes/**, charts/**, helm/**"),
  rule("infra", "asset/infra-kubernetes-host-namespace", "k8s/**, kubernetes/**, charts/**, helm/**"),
  rule("infra", "asset/infra-kubernetes-unpinned-image", "k8s/**, kubernetes/**, charts/**, helm/**"),
  rule("infra", "asset/infra-proxy-no-tls", "nginx/traefik/Caddy/Envoy/HAProxy config"),
  rule("infra", "asset/infra-proxy-missing-headers", "nginx/traefik/Caddy/Envoy/HAProxy config"),
  rule("infra", "asset/infra-proxy-no-rate-limit", "nginx/traefik/Caddy/Envoy/HAProxy config"),
  rule("infra", "asset/infra-proxy-exposed-admin", "nginx/traefik/Caddy/Envoy/HAProxy config"),
  rule("infra", "asset/infra-iac-open-ingress", "*.tf, *.tfvars, ansible playbooks/roles"),
  rule("infra", "asset/infra-iac-plaintext-secret", "*.tf, *.tfvars, ansible playbooks/roles"),
  rule("infra", "asset/infra-iac-privileged", "*.tf, *.tfvars, ansible playbooks/roles"),
  rule("infra", "asset/infra-systemd-root", "*.service, *.timer, *.socket, systemd/**"),
  rule("infra", "asset/infra-systemd-no-hardening", "*.service, *.timer, *.socket, systemd/**"),
  rule("infra", "asset/infra-observability-exposed-admin", "prometheus/grafana/loki/otel/tempo/jaeger/vector/datadog config"),
  rule("manifest", "asset/manifest-unpinned-dependency", MANIFEST),
]

/** Stable asset rule ids, so a finding family can be routed to its baseline. */
export const ASSET_RULE_IDS: ReadonlySet<string> = new Set(ASSET_RULES.map((entry) => entry.id))

export {
  ASSET_CANDIDATE_EXTENSIONS,
  ASSET_TYPES,
  ASSET_TYPE_IDS,
  ASSET_TYPE_BY_ID,
  MAX_ASSET_BYTES,
} from "./catalog"
export {
  assetExtension,
  assetTypeForPath,
  isAssetCandidatePath,
  listAssetFiles,
  listTextFiles,
  normalizeAssetPath,
  renderAssetTypeTable,
} from "./paths"
export { renderAssetSummary, runAssetAudit } from "./scan"
export { isStackManifestPath, stackFromManifest } from "./stack"
export {
  ASSET_REPRO,
  ASSET_RULE_VERSION,
  LineIndex,
  assetFinding,
  jsonDuplicateKeys,
  scanAssetFile,
  scanCssProject,
  tomlDuplicateKeys,
  yamlDuplicateKeys,
  type CssSource,
  type CssUsageCorpus,
} from "./detectors/index"
export type {
  AssetAuditOptions,
  AssetAuditResult,
  AssetCoverageStatus,
  AssetTypeCoverage,
  AssetUnchecked,
  AssetMatchSpec,
  AssetTypeSpec,
  StackSignal,
} from "./types"
