import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  ASSET_TYPES,
  jsonDuplicateKeys,
  renderAssetSummary,
  runAssetAudit,
  tomlDuplicateKeys,
  yamlDuplicateKeys,
} from "@/nocowboy/audit/rules/assets"
import { runAuditWorkflow, renderWorkflowText } from "@/nocowboy/audit/workflow"

const repositoryRoot = resolve(import.meta.dir, "../../../../../..")

function fixtureRoot(type: (typeof ASSET_TYPES)[number], variant: "bad" | "good"): string {
  return resolve(repositoryRoot, type.fixture[variant])
}

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-asset-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

describe("bad/good fixture for every asset type", () => {
  for (const type of ASSET_TYPES) {
    test(`${type.id}: the bad fixture trips every declared detector and the good fixture is clean`, () => {
      const bad = runAssetAudit({ root: fixtureRoot(type, "bad"), types: [type.id] })
      const seen = new Set(bad.findings.map((finding) => finding.ruleId))
      for (const ruleId of type.detectors) {
        expect(seen).toContain(ruleId)
      }
      expect(bad.findings.every((finding) => finding.confidence === "hypothesis")).toBe(true)
      expect(bad.findings.some((finding) => finding.severity === "warning")).toBe(true)

      const good = runAssetAudit({ root: fixtureRoot(type, "good"), types: [type.id] })
      expect(good.findings).toEqual([])
      expect(good.types.find((entry) => entry.type === type.id)?.status).toBe("checked")
    })
  }
})

describe("config drift scanners", () => {
  test("JSON duplicate keys are found in nested objects only", () => {
    const duplicates = jsonDuplicateKeys('{"a":{"x":1,"x":2},"b":[{"y":1},{"y":2}]}')
    expect(duplicates.map((entry) => entry.key)).toEqual(["x"])
  })

  test("YAML duplicate keys respect sibling parent blocks", () => {
    const duplicates = yamlDuplicateKeys("a:\n  x: 1\n  x: 2\nb:\n  x: 3\n")
    expect(duplicates.map((entry) => entry.key)).toEqual(["x"])
  })

  test("TOML duplicate keys are scoped to their table", () => {
    const duplicates = tomlDuplicateKeys("[a]\nx = 1\nx = 2\n[b]\nx = 3\n")
    expect(duplicates.map((entry) => entry.key)).toEqual(["x"])
  })

  test("secrets are detected but placeholders and references are not", () => {
    const root = project({
      "bad.yaml": 'token: "abcdef123456"\n',
      "good.yaml": 'token: "${TOKEN}"\npassword: "{{ db_password }}"\n',
    })
    const bad = runAssetAudit({ root, types: ["yaml"] })
    expect(bad.findings.map((finding) => finding.ruleId)).toContain("asset/yaml-secret")
    const good = runAssetAudit({ root: project({ "good.yaml": 'token: "${TOKEN}"\npassword: "{{ db_password }}"\n' }), types: ["yaml"] })
    expect(good.findings).toEqual([])
  })
})

describe("stack signals", () => {
  test("framework manifests are recorded as signals for StackPack detection", () => {
    const root = project({
      "package.json": '{"name":"app","dependencies":{"next":"15.0.0","react":"19.0.0"}}\n',
      "next.config.mjs": "export default {}\n",
      "pyproject.toml": "[project]\nname = 'app'\n",
    })
    const result = runAssetAudit({ root })
    const stacks = new Set(result.stackSignals.map((entry) => entry.stack))
    expect(stacks).toContain("nextjs")
    expect(stacks).toContain("python")
  })
})

describe("common report integration", () => {
  test("asset findings enter the workflow result, report text and unchecked zones without blocking", async () => {
    const root = project({
      "src/theme.css": ".card {\n  color: #ff0000;\n}\n",
      "static/logo.svg": "<svg></svg>\n",
    })
    const result = await runAuditWorkflow({ root, mode: "full", baselinePath: join(root, "baseline.json"), seenPath: null })

    expect(result.assets).toBeDefined()
    expect(result.findings.map((finding) => finding.ruleId)).toContain("asset/css-hardcoded-color")
    expect(result.assets?.unchecked.map((entry) => entry.id)).toContain("svg")
    expect(result.sections.unchecked.map((zone) => zone.subsystem)).toContain("asset:svg")
    expect(result.ratchet.counts.new).toBeGreaterThan(0)
    expect(result.ratchet.blockers).toEqual([])
    expect(result.ratchet.ok).toBe(true)
    expect(result.exitCode).toBe(0)

    const text = renderWorkflowText(result)
    expect(text).toContain("assets:")
    expect(text).toContain("asset:svg")
    expect(renderAssetSummary(result.assets!)).toContain("assets:")
  })
})

describe("runtime", () => {
  test("a repository-wide asset scan stays well inside the audit budget", () => {
    const result = runAssetAudit({ root: repositoryRoot })
    expect(result.files).toBeGreaterThan(100)
    expect(result.findings.length).toBeGreaterThan(0)
    expect(result.durationMs).toBeLessThan(15_000)
  })
})
