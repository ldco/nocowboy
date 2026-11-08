import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { CORE_RULES, coreRegistry } from "@/nocowboy/audit/registry"
import {
  ASSET_CANDIDATE_EXTENSIONS,
  ASSET_RULES,
  ASSET_TYPES,
  ASSET_TYPE_IDS,
  assetTypeForPath,
  isAssetCandidatePath,
  listAssetFiles,
  renderAssetTypeTable,
  runAssetAudit,
} from "@/nocowboy/audit/rules/assets"

const repositoryRoot = resolve(import.meta.dir, "../../../../../..")

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-asset-scope-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

describe("asset type catalog", () => {
  test("every type has at least one registered detector and a bad/good fixture", () => {
    const registry = coreRegistry()
    for (const type of ASSET_TYPES) {
      expect(type.detectors.length).toBeGreaterThan(0)
      for (const id of type.detectors) {
        expect(registry.get(type.language, id)).toBeDefined()
      }
      for (const variant of ["bad", "good"] as const) {
        expect(existsSync(join(repositoryRoot, type.fixture[variant]))).toBe(true)
      }
    }
  })

  test("the scope enumerates the remaining infrastructure configs explicitly", () => {
    for (const id of ["compose", "ci", "kubernetes", "helm", "terraform", "ansible", "observability"]) {
      expect(ASSET_TYPE_IDS).toContain(id)
    }
    const table = renderAssetTypeTable()
    for (const id of ["compose", "kubernetes", "terraform", "ansible", "observability"]) expect(table).toContain(id)
  })

  test("fully superseded infra families are delegated to the devops adapters", () => {
    // Dockerfile, proxy (nginx/traefik/Caddy/Envoy/HAProxy) and systemd defects
    // are owned by the conformance-gated audit/infra adapters. Keeping an asset
    // type here would produce a second verdict for the same defect.
    for (const id of ["docker", "nginx", "traefik", "caddy", "envoy", "haproxy", "systemd"]) {
      expect(ASSET_TYPE_IDS).not.toContain(id)
    }
    const retired = [
      "asset/infra-base-image-unpinned",
      "asset/infra-container-root",
      "asset/infra-compose-privileged",
      "asset/infra-compose-host-network",
      "asset/infra-kubernetes-privileged",
      "asset/infra-kubernetes-run-as-root",
      "asset/infra-kubernetes-unpinned-image",
      "asset/infra-proxy-no-tls",
      "asset/infra-proxy-missing-headers",
      "asset/infra-proxy-no-rate-limit",
      "asset/infra-proxy-exposed-admin",
      "asset/infra-iac-plaintext-secret",
      "asset/infra-systemd-root",
      "asset/infra-systemd-no-hardening",
    ]
    for (const id of retired) {
      expect(CORE_RULES.some((rule) => rule.id === id)).toBe(false)
    }
  })

  test("every detector rule is in the append-only core catalog and no rule is blocking", () => {
    const ruleIds = new Set(CORE_RULES.map((rule) => `${rule.language}/${rule.id}`))
    for (const rule of ASSET_RULES) {
      expect(ruleIds).toContain(`${rule.language}/${rule.id}`)
      expect(coreRegistry().get(rule.language, rule.id)?.blocking).toBeUndefined()
    }
    expect(CORE_RULES.filter((rule) => rule.id.startsWith("asset/")).length).toBe(ASSET_RULES.length)
  })

  test("representative paths classify into the right type, including infra configs", () => {
    const cases: Array<[string, string]> = [
      // Dockerfile, proxy and systemd are devops-adapter scope, not asset types.
      ["Dockerfile", "none"],
      ["deploy/Dockerfile.prod", "none"],
      ["deploy/nginx/nginx.conf", "none"],
      ["Caddyfile", "none"],
      ["haproxy.cfg", "none"],
      ["systemd/app.service", "none"],
      ["docker-compose.yml", "compose"],
      [".github/workflows/ci.yml", "ci"],
      ["k8s/deployment.yaml", "kubernetes"],
      ["charts/demo/templates/deployment.yaml", "helm"],
      // Traefik/Envoy YAML falls through to the generic YAML asset type.
      ["traefik/traefik.yml", "yaml"],
      ["envoy/envoy.yaml", "yaml"],
      ["infra/main.tf", "terraform"],
      ["ansible/roles/web/tasks/main.yml", "ansible"],
      ["monitoring/prometheus.yml", "observability"],
      ["migration/001.sql", "sql"],
      ["next.config.mjs", "manifest"],
      ["pyproject.toml", "manifest"],
      ["go.mod", "manifest"],
      ["Cargo.toml", "manifest"],
      ["composer.json", "manifest"],
      ["Gemfile", "manifest"],
      ["src/App.csproj", "manifest"],
      ["src/styles.css", "css"],
      ["public/index.html", "html"],
      ["config/app.json", "json"],
      ["config/app.yaml", "yaml"],
      ["config/app.toml", "toml"],
      ["docs/readme.md", "markdown"],
    ]
    for (const [path, expected] of cases) {
      expect(assetTypeForPath(path)?.id ?? "none").toBe(expected)
    }
  })
})

describe("unchecked is never clean", () => {
  test("a candidate asset with no detector is reported unchecked, not dropped", () => {
    const root = project({
      "src/styles.css": ":root { --space: 4px; }\n",
      "static/logo.svg": "<svg></svg>\n",
    })
    const result = runAssetAudit({ root })
    expect(isAssetCandidatePath("static/logo.svg")).toBe(true)
    expect(ASSET_CANDIDATE_EXTENSIONS.has("svg")).toBe(true)
    expect(result.unchecked).toContainEqual({
      id: "svg",
      language: "svg",
      reason: "no-detector",
      files: 1,
      examples: ["static/logo.svg"],
    })
    expect(result.types.map((entry) => entry.type)).not.toContain("svg")
    // Every candidate file lands in a type or in the unchecked bucket.
    const typed = result.types.reduce((total, entry) => total + entry.files, 0)
    const unchecked = result.unchecked.reduce((total, entry) => total + entry.files, 0)
    expect(typed + unchecked).toBe(result.files)
  })

  test("the repository walk includes non-code assets and records fixture assets", () => {
    const root = project({
      "src/app.ts": "export const x = 1\n",
      "src/theme.css": ".a { color: red }\n",
      "docs/readme.md": "# hi\n",
      "k8s/deployment.yaml": "kind: Deployment\n",
      "test/fixtures/broken.css": ".x { color: red }\n",
      "node_modules/pkg/index.css": ".x { color: red }\n",
    })
    const files = listAssetFiles(root)
    expect(files).toContain("src/theme.css")
    expect(files).toContain("docs/readme.md")
    expect(files).toContain("k8s/deployment.yaml")
    expect(files).not.toContain("src/app.ts")
    // Fixture assets are entered so the scan can report them as unchecked.
    expect(files).toContain("test/fixtures/broken.css")
    expect(files).not.toContain("node_modules/pkg/index.css")
  })

  test("generated, fixture and backlog assets are recorded unchecked, never clean", () => {
    const root = project({
      "src/real.css": ".real { color: red }\n",
      "src/app.min.css": ".min { color: red }\n",
      "src/generated/bundle.css": ".bundle { color: red }\n",
      "test/fixtures/bad.css": ".bad { color: red }\n",
      "docs/backlog/working/ticket.md": "# ticket\n",
    })
    const result = runAssetAudit({ root })
    expect(result.findings.every((finding) => !finding.path.includes(".min."))).toBe(true)
    expect(result.findings.every((finding) => !finding.path.includes("fixtures"))).toBe(true)
    expect(result.findings.every((finding) => !finding.path.includes("backlog"))).toBe(true)
    expect(result.unchecked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "generated", reason: "generated", files: 2 }),
        expect.objectContaining({ id: "fixture", reason: "fixture", files: 1 }),
        expect.objectContaining({ id: "backlog", reason: "backlog", files: 1 }),
      ]),
    )
    expect(result.types.find((entry) => entry.type === "css")?.files).toBe(1)
  })
})
