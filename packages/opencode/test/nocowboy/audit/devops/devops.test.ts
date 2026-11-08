import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  DEVOPS_RULES,
  DEVOPS_MANUAL_CONTROLS,
  renderDevopsSection,
  runDevopsAudit,
} from "@/nocowboy/audit/rules/devops"
import {
  INFRA_ADAPTERS,
  probeValidators,
  renderValidatorLine,
  runShippedInfraConformance,
  shippedInfraRegistry,
  InfraAdapterRegistry,
  type InfraAdapter,
} from "@/nocowboy/audit/infra"
import { isInfraScopePath } from "@/nocowboy/audit/capability"
import { coreRegistry } from "@/nocowboy/audit/registry"
import { runAssetAudit } from "@/nocowboy/audit/rules/assets"
import { INFRA_RULE_IDS } from "@/nocowboy/audit/infra/rules"
import { infraFinding } from "@/nocowboy/audit/infra/checks"

const FAMILY_TOOLS: Record<string, readonly string[]> = {
  docker: ["docker", "compose"],
  kubernetes: ["kubernetes"],
  nginx: ["nginx"],
  traefik: ["traefik"],
  ci: ["github-actions"],
}

const repositoryRoot = resolve(import.meta.dir, "../../../../../..")
const fixtures = join(import.meta.dir, "fixtures")

/** Required adapter families and the rules their bad fixture must trip. */
const ADAPTER_CASES: Record<string, readonly string[]> = {
  docker: [
    INFRA_RULE_IDS.docker.latestTag,
    INFRA_RULE_IDS.docker.secretInBuild,
    INFRA_RULE_IDS.docker.rootUser,
    INFRA_RULE_IDS.docker.missingHealthcheck,
    INFRA_RULE_IDS.docker.privilegedContainer,
    INFRA_RULE_IDS.docker.hostNetwork,
    INFRA_RULE_IDS.docker.dockerSocketMount,
    INFRA_RULE_IDS.docker.exposedServicePort,
    INFRA_RULE_IDS.docker.missingDockerignore,
  ],
  kubernetes: [
    INFRA_RULE_IDS.kubernetes.latestTag,
    INFRA_RULE_IDS.kubernetes.privilegedContainer,
    INFRA_RULE_IDS.kubernetes.runAsRoot,
    INFRA_RULE_IDS.kubernetes.missingResources,
    INFRA_RULE_IDS.kubernetes.missingProbes,
    INFRA_RULE_IDS.kubernetes.hostPath,
    INFRA_RULE_IDS.kubernetes.secretInEnv,
    INFRA_RULE_IDS.kubernetes.clusterAdminBinding,
    INFRA_RULE_IDS.kubernetes.missingNetworkPolicy,
  ],
  nginx: [
    INFRA_RULE_IDS.nginx.missingTlsRedirect,
    INFRA_RULE_IDS.nginx.deprecatedTls,
    INFRA_RULE_IDS.nginx.exposedAdmin,
    INFRA_RULE_IDS.nginx.upstreamSingle,
    INFRA_RULE_IDS.nginx.proxyPassInsecure,
    INFRA_RULE_IDS.nginx.missingSecurityHeaders,
    INFRA_RULE_IDS.nginx.missingClientMaxBody,
    INFRA_RULE_IDS.nginx.noRateLimit,
    INFRA_RULE_IDS.nginx.noTimeout,
  ],
  traefik: [
    INFRA_RULE_IDS.traefik.noCertResolver,
    INFRA_RULE_IDS.traefik.dashboardExposed,
    INFRA_RULE_IDS.traefik.singleReplica,
    INFRA_RULE_IDS.traefik.insecureDashboard,
    INFRA_RULE_IDS.traefik.missingTlsRedirect,
    INFRA_RULE_IDS.traefik.weakTls,
    INFRA_RULE_IDS.traefik.missingSecurityHeaders,
    INFRA_RULE_IDS.traefik.noRateLimit,
    INFRA_RULE_IDS.traefik.noTimeout,
  ],
  caddy: [
    INFRA_RULE_IDS.caddy.plainHttp,
    INFRA_RULE_IDS.caddy.exposedAdmin,
    INFRA_RULE_IDS.caddy.missingSecurityHeaders,
    INFRA_RULE_IDS.caddy.proxyInsecure,
    INFRA_RULE_IDS.caddy.noRateLimit,
    INFRA_RULE_IDS.caddy.noTimeout,
  ],
  envoy: [
    INFRA_RULE_IDS.envoy.adminExposed,
    INFRA_RULE_IDS.envoy.missingTls,
    INFRA_RULE_IDS.envoy.missingSecurityHeaders,
    INFRA_RULE_IDS.envoy.missingTimeout,
    INFRA_RULE_IDS.envoy.noRateLimit,
  ],
  haproxy: [
    INFRA_RULE_IDS.haproxy.missingTls,
    INFRA_RULE_IDS.haproxy.exposedStats,
    INFRA_RULE_IDS.haproxy.missingTimeout,
    INFRA_RULE_IDS.haproxy.plaintextSecret,
    INFRA_RULE_IDS.haproxy.missingSecurityHeaders,
    INFRA_RULE_IDS.haproxy.noRateLimit,
  ],
  ci: [
    INFRA_RULE_IDS.ci.unpinnedAction,
    INFRA_RULE_IDS.ci.broadPermissions,
    INFRA_RULE_IDS.ci.pullRequestTarget,
    INFRA_RULE_IDS.ci.scriptInjection,
    INFRA_RULE_IDS.ci.missingTimeout,
    INFRA_RULE_IDS.ci.plaintextSecret,
  ],
}

function fixture(...parts: string[]): string {
  return join(fixtures, ...parts)
}

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-devops-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function readFixture(...parts: string[]): { path: string; source: string } {
  return { path: parts.join("/"), source: readFileSync(fixture(...parts), "utf-8") }
}

describe("tool detection", () => {
  for (const family of ["docker", "kubernetes", "nginx", "traefik", "ci"] as const) {
    test(`${family}: the bad fixture is detected and checked`, () => {
      const result = runDevopsAudit(fixture(family, "bad"))
      expect(result.detected.length).toBeGreaterThan(0)
      for (const id of FAMILY_TOOLS[family] ?? []) {
        expect({ id, status: result.tools.find((tool) => tool.id === id)?.status }).toEqual({ id, status: "checked" })
      }
    })
  }

  test("every CI tool is detected and routed to the ci adapter", () => {
    const root = project({
      ".gitlab-ci.yml": 'image: "node:20.11.0"\ntest:\n  script: npm ci\n',
      Jenkinsfile: "pipeline {\n  agent any\n}\n",
      ".drone.yml": 'kind: pipeline\nsteps:\n  - name: test\n    image: "node:20.11.0"\n',
      ".woodpecker.yml": 'steps:\n  - name: test\n    image: "node:20.11.0"\n',
    })
    const result = runDevopsAudit(root)
    for (const id of ["gitlab-ci", "jenkins", "drone", "woodpecker"]) {
      expect({ id, detected: result.detected.some((tool) => tool.id === id && tool.adapter === "ci") }).toEqual({ id, detected: true })
    }
    expect(result.findings).toEqual([])
  })

  test("Helm and Kustomize route to the Kubernetes adapter", () => {
    const root = project({
      "Chart.yaml": "apiVersion: v2\nname: app\nversion: 1.0.0\n",
      "kustomization.yaml": "apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: []\n",
    })
    const result = runDevopsAudit(root)
    for (const id of ["helm", "kustomize"]) {
      expect({ id, adapter: result.detected.find((tool) => tool.id === id)?.adapter }).toEqual({ id, adapter: "kubernetes" })
    }
  })

  test("a data-store client in a manifest is detected", () => {
    const root = project({
      "package.json": JSON.stringify({ dependencies: { pg: "8.0.0", redis: "5.0.0", mongoose: "8.0.0" } }),
    })
    const result = runDevopsAudit(root)
    for (const id of ["postgres", "redis", "mongo"]) {
      expect({ id, detected: result.detected.some((tool) => tool.id === id) }).toEqual({ id, detected: true })
    }
  })
})

describe("adapters: defect and clean cases", () => {
  for (const [family, rules] of Object.entries(ADAPTER_CASES)) {
    test(`${family}: the bad fixture trips every declared rule and the good fixture is clean`, () => {
      const bad = runDevopsAudit(fixture(family, "bad"))
      const seen = new Set(bad.findings.map((finding) => finding.ruleId))
      for (const ruleId of rules) expect({ family, ruleId, seen: seen.has(ruleId) }).toEqual({ family, ruleId, seen: true })
      expect(bad.findings.every((finding) => finding.confidence === "hypothesis")).toBe(true)

      const good = runDevopsAudit(fixture(family, "good"))
      expect(good.findings).toEqual([])
      expect(good.detected.length).toBeGreaterThan(0)
      expect(good.tools.every((tool) => tool.status !== "unchecked")).toBe(true)
    })
  }
})

describe("script injection is limited to user-controlled fields", () => {
  test("a commit SHA from github.event.before is not a script-injection finding", () => {
    const root = project({
      ".github/workflows/ci.yml": [
        "name: ci",
        "on: push",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-24.04",
        "    timeout-minutes: 15",
        "    steps:",
        "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
        '      - run: BASE="${{ github.event.before }}"',
        "",
      ].join("\n"),
    })
    const result = runDevopsAudit(root)
    expect(result.findings.filter((finding) => finding.ruleId === INFRA_RULE_IDS.ci.scriptInjection)).toEqual([])
  })

  test("a pull-request title in a run step is a script-injection finding", () => {
    const root = project({
      ".github/workflows/ci.yml": [
        "name: ci",
        "on: pull_request",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-24.04",
        "    timeout-minutes: 15",
        "    steps:",
        "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
        '      - run: echo "${{ github.event.pull_request.title }}"',
        "",
      ].join("\n"),
    })
    const result = runDevopsAudit(root)
    expect(result.findings.some((finding) => finding.ruleId === INFRA_RULE_IDS.ci.scriptInjection)).toBe(true)
  })
})

describe("a tool without an adapter is unchecked, never clean", () => {
  test("the unsupported fixture lists every detected tool as unchecked", () => {
    const result = runDevopsAudit(fixture("unchecked"))
    for (const id of ["pulumi", "cloudformation", "mongo", "kafka", "rabbitmq", "grafana", "loki", "sealed-secrets", "cdn", "supervisor", "cron"]) {
      expect({ id, unsupported: result.unsupported.some((entry) => entry.id === id) }).toEqual({ id, unsupported: true })
      expect({ id, unchecked: result.coverage.entries.some((entry) => entry.id === id && entry.status === "unchecked") }).toEqual({ id, unchecked: true })
    }
    expect(result.findings).toEqual([])
    for (const id of ["compose", "kubernetes"]) {
      expect({ id, checked: result.tools.some((tool) => tool.id === id && tool.status === "checked") }).toEqual({ id, checked: true })
    }
  })

  test("a Pulumi-only repository is reported unchecked, not as a pass", () => {
    const root = project({ "Pulumi.yaml": "name: edge-api\nruntime: nodejs\n" })
    const result = runDevopsAudit(root)
    expect(result.findings).toEqual([])
    expect(result.unsupported.map((entry) => entry.id)).toContain("pulumi")
    expect(result.coverage.entries.find((entry) => entry.id === "pulumi")?.status).toBe("unchecked")
    expect(renderDevopsSection(result).join("\n")).toContain("unchecked (detected, no adapter):")
  })
})

describe("the filesystem walker reads uncommon infra file names", () => {
  test("my.cnf is read and the MySQL adapter checks it", () => {
    const root = project({ "my.cnf": "[mysqld]\nbind-address = 0.0.0.0\n" })
    const result = runDevopsAudit(root)
    expect(result.findings.map((finding) => finding.ruleId)).toContain(INFRA_RULE_IDS.mysql.publicBind)
  })
})

describe("every adapter detects its tool and fires on its defect corpus", () => {
  for (const adapter of INFRA_ADAPTERS) {
    test(adapter.id, () => {
      const root = project(Object.fromEntries(adapter.conformance.defect.map((file) => [file.path, file.source])))
      const result = runDevopsAudit(root)
      expect(
        result.tools.filter((tool) => adapter.tools.includes(tool.id) && tool.status === "checked").length,
      ).toBeGreaterThan(0)
      expect(result.findings.length).toBeGreaterThan(0)
    })
  }
})

describe("conformance gate", () => {
  test("every shipped adapter passes its defect and clean corpora", () => {
    expect(runShippedInfraConformance()).toEqual([])
    expect(shippedInfraRegistry().ids()).toEqual([
      "ansible",
      "caddy",
      "ci",
      "cloudflare",
      "docker",
      "envoy",
      "haproxy",
      "kubernetes",
      "mysql",
      "nginx",
      "otel",
      "postgres",
      "prometheus",
      "redis",
      "s3",
      "sops",
      "systemd",
      "terraform",
      "traefik",
      "vault",
    ])
  })

  test("an adapter with no clean corpus cannot register", () => {
    const adapter: InfraAdapter = {
      id: "broken",
      title: "Broken",
      category: "containers",
      tools: ["broken"],
      matches: () => true,
      analyze: () => [],
      conformance: { defect: [{ path: "Dockerfile", source: "FROM node:latest\n" }], clean: [] },
    }
    expect(() => new InfraAdapterRegistry().register(adapter)).toThrow(/failed conformance/)
  })

  test("an adapter whose clean corpus fires cannot register", () => {
    const adapter: InfraAdapter = {
      id: "noisy",
      title: "Noisy",
      category: "containers",
      tools: ["noisy"],
      matches: () => true,
      analyze: (files) =>
        files.map((file) =>
          infraFinding({
            ruleId: INFRA_RULE_IDS.docker.latestTag,
            path: file.path,
            line: 1,
            message: "noise",
            evidence: ["noise"],
          }),
        ),
      conformance: {
        defect: [{ path: "bad.conf", source: "x" }],
        clean: [{ path: "good.conf", source: "y" }],
      },
    }
    expect(() => new InfraAdapterRegistry().register(adapter)).toThrow(/clean corpus produced/)
  })
})

describe("evidence is file:line plus a documented config check", () => {
  test("every finding anchors to path:line and names the config check", () => {
    const result = runDevopsAudit(fixture("nginx", "bad"))
    expect(result.findings.length).toBeGreaterThan(0)
    for (const finding of result.findings) {
      expect(finding.evidence[0]?.startsWith(`${finding.path}:${finding.line} — `)).toBe(true)
      expect(finding.evidence.some((item) => item === `config check: ${finding.ruleId} (deterministic read of ${finding.path})`)).toBe(true)
    }
  })

  test("validators are never fabricated: missing binary is not-installed with no output", () => {
    const detected = runDevopsAudit(fixture("nginx", "bad")).detected
    const outcomes = probeValidators("/repo", detected, {
      which: () => undefined,
      run: () => ({ exitCode: 0, output: "this must never appear" }),
    })
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]).toEqual({ tool: "nginx", command: "nginx -t -c nginx.conf", ran: false, reason: "not-installed" })
    const text = renderValidatorLine(outcomes[0]!)
    expect(text).toContain("not-installed")
    expect(text).toContain("deterministic config check applied")
    expect(text).not.toContain("exit 0")
    expect("output" in outcomes[0]!).toBe(false)
  })

  test("a real validator run captures the command output verbatim", () => {
    const detected = runDevopsAudit(fixture("nginx", "bad")).detected
    const outcomes = probeValidators("/repo", detected, {
      which: (binary) => `/usr/bin/${binary}`,
      run: () => ({ exitCode: 0, output: "nginx: configuration file test is successful" }),
    })
    expect(outcomes[0]).toEqual({
      tool: "nginx",
      command: "nginx -t -c nginx.conf",
      ran: true,
      exitCode: 0,
      output: "nginx: configuration file test is successful",
    })
    expect(renderValidatorLine(outcomes[0]!)).toContain("nginx: configuration file test is successful")
  })

  test("a validator that cannot spawn is reported, not guessed", () => {
    const detected = runDevopsAudit(fixture("nginx", "bad")).detected
    const outcomes = probeValidators("/repo", detected, {
      which: () => "/usr/bin/nginx",
      run: () => undefined,
    })
    expect(outcomes[0]).toMatchObject({ tool: "nginx", ran: false, reason: "spawn-failed" })
  })
})

describe("report section", () => {
  test("groups findings by tool and names unchecked tools and attestations", () => {
    const analysis = runDevopsAudit("unused", {
      sources: [
        readFixture("docker", "bad", "Dockerfile"),
        readFixture("docker", "bad", "docker-compose.yml"),
        readFixture("kubernetes", "bad", "deployment.yaml"),
        readFixture("kubernetes", "bad", "rbac.yaml"),
        { path: "Pulumi.yaml", source: "name: edge-api\nruntime: nodejs\n" },
      ],
    })
    const text = renderDevopsSection(analysis).join("\n")
    expect(text).toContain("## DevOps")
    expect(text).toContain("tools:")
    expect(text).toContain("docker [checked]")
    expect(text).toContain("kubernetes [checked]")
    expect(text).toContain("pulumi [unchecked]")
    expect(text).toContain("findings (")
    expect(text).toContain("  [docker]")
    expect(text).toContain("  [kubernetes]")
    expect(text).toContain("unchecked (detected, no adapter):")
    expect(text).toContain("attestation required (manual, not auto-checked):")
    for (const control of DEVOPS_MANUAL_CONTROLS) expect(text).toContain(control.id)
    expect(text).toContain("validators: not probed")
  })

  test("a report that did not run the devops pass says so", () => {
    expect(renderDevopsSection(undefined).join("\n")).toContain("Not run: the audit did not execute the devops pass.")
  })
})

describe("registry registration", () => {
  test("every devops rule is in the append-only core catalog", () => {
    const registry = coreRegistry()
    for (const rule of DEVOPS_RULES) expect(registry.get(rule.language, rule.id)).toBeDefined()
  })

  test("no devops rule is a hard merge gate without the shared precision corpus", () => {
    const registry = coreRegistry()
    for (const rule of DEVOPS_RULES) {
      expect({ rule: rule.id, blocking: registry.get(rule.language, rule.id)?.blocking }).toEqual({ rule: rule.id, blocking: undefined })
    }
    const ids = new Set<string>()
    for (const rule of DEVOPS_RULES) {
      expect({ rule: rule.id, duplicate: ids.has(rule.id) }).toEqual({ rule: rule.id, duplicate: false })
      ids.add(rule.id)
    }
  })
})

describe("retired asset/infra rules do not duplicate a devops verdict", () => {
  test("nginx/good has one verdict: the devops adapter is clean and no asset proxy rule fires", () => {
    const asset = runAssetAudit({ root: fixture("nginx", "good") })
    expect(asset.findings.filter((finding) => finding.ruleId.startsWith("asset/infra-proxy-"))).toEqual([])
    expect(runDevopsAudit(fixture("nginx", "good")).findings).toEqual([])
  })

  test("traefik/good has one verdict: the devops adapter is clean and no asset proxy rule fires", () => {
    const asset = runAssetAudit({ root: fixture("traefik", "good") })
    expect(asset.findings.filter((finding) => finding.ruleId.startsWith("asset/infra-proxy-"))).toEqual([])
    expect(runDevopsAudit(fixture("traefik", "good")).findings).toEqual([])
  })

  test("Dockerfile defects come from the devops adapter only", () => {
    const asset = runAssetAudit({ root: fixture("docker", "bad") })
    expect(
      asset.findings.filter(
        (finding) =>
          finding.ruleId === "asset/infra-base-image-unpinned" || finding.ruleId === "asset/infra-container-root",
      ),
    ).toEqual([])
    const devops = runDevopsAudit(fixture("docker", "bad"))
    expect(devops.findings.filter((finding) => finding.ruleId === INFRA_RULE_IDS.docker.latestTag)).toHaveLength(1)
    expect(devops.findings.filter((finding) => finding.ruleId === INFRA_RULE_IDS.docker.rootUser)).toHaveLength(1)
  })
})

describe("capability scope", () => {
  test("devops files are scope, source files are not", () => {
    for (const path of [
      "Dockerfile",
      "deploy/nginx.conf",
      "infra/main.tf",
      "deploy/app.service",
      ".github/workflows/ci.yml",
      "playbook.yml",
      "Chart.yaml",
    ]) {
      expect({ path, infra: isInfraScopePath(path) }).toEqual({ path, infra: true })
    }
    for (const path of ["src/index.ts", "package.json", "docs/readme.md", "src/app.py"]) {
      expect({ path, infra: isInfraScopePath(path) }).toEqual({ path, infra: false })
    }
  })
})

describe("runtime", () => {
  test("a repository-wide devops scan stays inside the audit budget", () => {
    const started = performance.now()
    const result = runDevopsAudit(repositoryRoot)
    const elapsed = performance.now() - started
    expect(result.coverage.files).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(30_000)
  })
})
