/**
 * The non-code asset catalog.
 *
 * `NON_CODE_EXTENSIONS` in `capability.ts` keeps styles, markup, configs,
 * infrastructure and docs out of the graph audit — by construction those files
 * are invisible to every rule that needs a symbol graph. This catalog is the
 * single source of truth for the scope that replaces that blind spot: every
 * asset type the audit knows, the stable detector ids it runs, and the bad/good
 * fixture pair that proves it.
 *
 * A candidate asset that matches no type is never dropped; the scan reports it
 * as `unchecked`. A type without a detector is not expressible: every entry
 * below must name at least one rule.
 */

import type { AssetTypeSpec } from "./types"

const FIXTURES = "packages/opencode/test/nocowboy/audit/assets/fixtures"

const KUBERNETES_DETECTORS = [
  "asset/infra-kubernetes-privileged",
  "asset/infra-kubernetes-run-as-root",
  "asset/infra-kubernetes-host-namespace",
  "asset/infra-kubernetes-unpinned-image",
]

const PROXY_DETECTORS = [
  "asset/infra-proxy-no-tls",
  "asset/infra-proxy-missing-headers",
  "asset/infra-proxy-no-rate-limit",
  "asset/infra-proxy-exposed-admin",
]

const IAC_DETECTORS = [
  "asset/infra-iac-open-ingress",
  "asset/infra-iac-plaintext-secret",
  "asset/infra-iac-privileged",
]

function type(
  id: string,
  title: string,
  language: string,
  detectors: readonly string[],
  match: AssetTypeSpec["match"],
): AssetTypeSpec {
  return {
    id,
    title,
    language,
    detectors,
    match,
    fixture: { bad: `${FIXTURES}/${id}/bad`, good: `${FIXTURES}/${id}/good` },
  }
}

/**
 * Priority-ordered. A more specific type comes first: `docker-compose.yml` is a
 * compose file, not generic YAML; `next.config.js` is a framework manifest, not
 * a generic script; `k8s/deployment.yaml` is infrastructure, not config.
 */
export const ASSET_TYPES: readonly AssetTypeSpec[] = [
  type("docker", "Dockerfile", "infra", ["asset/infra-base-image-unpinned", "asset/infra-container-root"], {
    basenames: ["dockerfile"],
    basenamePrefixes: ["dockerfile."],
    basenameSuffixes: [".dockerfile"],
  }),
  type("compose", "Docker Compose", "infra", ["asset/infra-compose-privileged", "asset/infra-compose-host-network", "asset/infra-compose-unpinned-image"], {
    basenames: ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"],
  }),
  type("ci", "CI workflow", "yaml", ["asset/ci-permissions"], {
    pathPrefixes: [".github/workflows/"],
    extensions: ["yml", "yaml"],
  }),
  type("kubernetes", "Kubernetes manifest", "infra", KUBERNETES_DETECTORS, {
    segments: ["k8s", "kubernetes"],
    extensions: ["yml", "yaml"],
  }),
  type("helm", "Helm chart", "infra", KUBERNETES_DETECTORS, {
    segments: ["charts", "helm"],
    extensions: ["yml", "yaml"],
  }),
  type("nginx", "nginx", "infra", PROXY_DETECTORS, {
    basenames: ["nginx.conf"],
    basenameSuffixes: [".nginx.conf"],
    segments: ["nginx"],
  }),
  type("traefik", "Traefik", "infra", PROXY_DETECTORS, {
    basenames: ["traefik.yml", "traefik.yaml", "traefik.toml"],
    segments: ["traefik"],
  }),
  type("caddy", "Caddy", "infra", PROXY_DETECTORS, {
    basenames: ["caddyfile"],
    segments: ["caddy"],
  }),
  type("envoy", "Envoy", "infra", PROXY_DETECTORS, {
    basenames: ["envoy.yml", "envoy.yaml", "envoy.json"],
    segments: ["envoy"],
  }),
  type("haproxy", "HAProxy", "infra", PROXY_DETECTORS, {
    basenames: ["haproxy.cfg"],
    segments: ["haproxy"],
  }),
  type("terraform", "Terraform", "infra", IAC_DETECTORS, { extensions: ["tf", "tfvars"] }),
  type("ansible", "Ansible", "infra", IAC_DETECTORS, {
    basenames: ["ansible.cfg"],
    basenamePrefixes: ["playbook"],
    segments: ["ansible", "roles"],
    extensions: ["yml", "yaml"],
  }),
  type("systemd", "systemd unit", "infra", ["asset/infra-systemd-root", "asset/infra-systemd-no-hardening"], {
    extensions: ["service", "timer", "socket", "mount"],
  }),
  type("observability", "Observability config", "infra", ["asset/infra-observability-exposed-admin"], {
    basenames: ["prometheus.yml", "prometheus.yaml", "alertmanager.yml", "alertmanager.yaml", "loki.yml", "loki.yaml", "otel-collector.yml", "otel-collector.yaml", "tempo.yml", "tempo.yaml", "jaeger.yml", "jaeger.yaml", "vector.toml", "datadog.yaml"],
    basenamePrefixes: ["grafana", "prometheus.", "loki."],
    segments: ["monitoring", "observability"],
    extensions: ["yml", "yaml", "toml"],
  }),
  type("sql", "SQL", "sql", ["asset/sql-destructive-statement", "asset/sql-missing-index", "asset/sql-table-without-primary-key"], {
    extensions: ["sql"],
  }),
  type("manifest", "Framework manifest", "manifest", ["asset/manifest-unpinned-dependency"], {
    basenames: ["pyproject.toml", "go.mod", "cargo.toml", "pom.xml", "composer.json", "gemfile", "build.gradle", "build.gradle.kts"],
    basenamePrefixes: ["next.config.", "svelte.config.", "nuxt.config.", "vite.config.", "astro.config.", "remix.config."],
    basenameSuffixes: [".csproj"],
  }),
  type("css", "CSS", "css", [
    "asset/css-hardcoded-color",
    "asset/css-magic-spacing",
    "asset/css-important",
    "asset/css-z-index",
    "asset/css-unused-selector",
    "asset/css-unused-token",
    "asset/css-undefined-token",
  ], { extensions: ["css", "scss", "sass", "less"] }),
  type("html", "HTML", "html", ["asset/html-image-alt", "asset/html-form-label", "asset/html-inline-handler", "asset/html-lang"], {
    extensions: ["html", "htm"],
  }),
  type("json", "JSON config", "json", ["asset/json-secret", "asset/json-duplicate-key", "asset/json-package-script"], {
    extensions: ["json", "jsonc", "json5"],
  }),
  type("yaml", "YAML config", "yaml", ["asset/yaml-secret", "asset/yaml-duplicate-key"], {
    extensions: ["yml", "yaml"],
  }),
  type("toml", "TOML config", "toml", ["asset/toml-secret", "asset/toml-duplicate-key"], {
    extensions: ["toml"],
  }),
  type("markdown", "Markdown", "markdown", ["asset/markdown-broken-link", "asset/markdown-stale-reference"], {
    extensions: ["md", "markdown", "mdx"],
  }),
]

export const ASSET_TYPE_IDS: readonly string[] = ASSET_TYPES.map((entry) => entry.id)

export const ASSET_TYPE_BY_ID: ReadonlyMap<string, AssetTypeSpec> = new Map(
  ASSET_TYPES.map((entry) => [entry.id, entry]),
)

/**
 * Extensions that make a file part of the asset scope even when no type claims
 * it. An unclaimed extension is `unchecked`, never silently skipped. SVG is the
 * canonical example: it is a real asset and the audit has no SVG detector yet.
 */
export const ASSET_CANDIDATE_EXTENSIONS: ReadonlySet<string> = new Set([
  "css", "scss", "sass", "less",
  "html", "htm",
  "json", "jsonc", "json5",
  "yml", "yaml",
  "md", "markdown", "mdx",
  "sql",
  "toml",
  "tf", "tfvars",
  "service", "timer", "socket", "mount",
  "svg",
])

/** Files larger than this are not loaded; they are reported as unchecked, not dropped. */
export const MAX_ASSET_BYTES = 2_000_000
