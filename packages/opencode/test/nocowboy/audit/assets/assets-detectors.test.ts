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

describe("markdown package-relative references", () => {
  test("src/... resolves inside a workspace package, not only at the repo root", () => {
    const root = project({
      "packages/app/package.json": "{}\n",
      "packages/app/src/real.ts": "export const x = 1\n",
      "docs/readme.md": "See `src/real.ts` and `src/missing.ts`.\n",
    })
    const result = runAssetAudit({ root, types: ["markdown"] })
    const stale = result.findings.filter((finding) => finding.ruleId === "asset/markdown-stale-reference")
    expect(stale.map((finding) => finding.evidence[0])).toEqual(["src/missing.ts"])
  })

  test("an untracked file cannot satisfy a relative link (deterministic baseline)", () => {
    const root = project({
      "docs/target.md": "# Target\n",
      "docs/readme.md": "[tracked](./target.md) [untracked](./untracked.md)\n",
    })
    Bun.spawnSync(["git", "-C", root, "init", "-q"])
    Bun.spawnSync(["git", "-C", root, "add", "docs/target.md", "docs/readme.md"])
    writeFileSync(join(root, "docs", "untracked.md"), "# Untracked\n")
    const result = runAssetAudit({ root, types: ["markdown"] })
    const broken = result.findings.filter((finding) => finding.ruleId === "asset/markdown-broken-link")
    expect(broken.map((finding) => finding.evidence[0])).toEqual(["[untracked](./untracked.md)"])
  })

  test("documented runtime/dependency paths are not stale references", () => {
    const root = project({
      "docs/readme.md": "State lives in `.nocowboy/audit/seen.json`; the binary is `packages/opencode/node_modules/.bin/rg`.\n",
    })
    const result = runAssetAudit({ root, types: ["markdown"] })
    expect(result.findings).toEqual([])
  })

  test("a report-artifact reference is a fixed point: absent, untracked and tracked agree", () => {
    const doc =
      "The artifact is `docs/audit/2026-11-11-project-audit.md` and `docs/audit/2026-11-11-project-audit.sarif.json`.\n"

    // Tree WITHOUT the artifact: a doc that cites the run's own output.
    const without = project({ "docs/readme.md": doc })
    Bun.spawnSync(["git", "-C", without, "init", "-q"])
    Bun.spawnSync(["git", "-C", without, "add", "."])
    const findingsWithout = runAssetAudit({ root: without, types: ["markdown"] }).findings

    // Same tree WITH the artifact, present but untracked: the generating state.
    const withArtifact = project({
      "docs/readme.md": doc,
      "docs/audit/2026-11-11-project-audit.md": "# NoCowboy Project Audit\n\nThis audit report is generated.\n",
    })
    Bun.spawnSync(["git", "-C", withArtifact, "init", "-q"])
    Bun.spawnSync(["git", "-C", withArtifact, "add", "docs/readme.md"])
    const findingsUntracked = runAssetAudit({ root: withArtifact, types: ["markdown"] }).findings

    // Tracked.
    Bun.spawnSync(["git", "-C", withArtifact, "add", "docs/audit/2026-11-11-project-audit.md"])
    const findingsTracked = runAssetAudit({ root: withArtifact, types: ["markdown"] }).findings

    // The run's own output is a fixed point: the artifact is never stale and
    // never scanned as a source, so all three states give the same finding set.
    expect(findingsWithout.filter((f) => f.ruleId === "asset/markdown-stale-reference")).toEqual([])
    expect(findingsUntracked).toEqual(findingsWithout)
    expect(findingsTracked).toEqual(findingsWithout)
  })
})

describe("CSS token definitions", () => {
  test("vendor prefixes and string-literal declarations are not undefined tokens", () => {
    const root = project({
      "src/state/keyboard.ts": 'export const KEYBOARD_INSET_VAR = "--nb-keyboard-inset"\n',
      "src/styles.css":
        ":root { --local: 1px; }\n.x { width: var(--kb-accordion-content-height); height: var(--nb-keyboard-inset); top: var(--local); bottom: var(--missing-token); }\n",
    })
    const result = runAssetAudit({ root, types: ["css"] })
    const undefinedTokens = result.findings
      .filter((finding) => finding.ruleId === "asset/css-undefined-token")
      .map((finding) => finding.evidence[0])
    expect(undefinedTokens).toEqual(["var(--missing-token)"])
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
