import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { analyzeRiseFiles, runRiseAudit } from "../../../../src/nocowboy/audit/rules/architecture/scan"
import { renderRiseSection, renderRiseSummary } from "../../../../src/nocowboy/audit/rules/architecture/report"
import {
  RISE_PILLARS,
  RISE_RULE_IDS,
  RISE_RULES,
} from "../../../../src/nocowboy/audit/rules/architecture/catalog"
import { RISE_PILLAR_IDS } from "../../../../src/nocowboy/audit/rules/architecture/types"
import { RISE_CORPUS, scanRiseCorpus } from "../../../../src/nocowboy/audit/precision/corpus/rise"
import { RISE_PROFILES } from "../../../../src/nocowboy/audit/stacks/profiles"
import { listAuditSourceFiles } from "../../../../src/nocowboy/audit/capability"
import { coreRegistry } from "../../../../src/nocowboy/audit/registry"
import type { SourceFile } from "../../../../src/nocowboy/audit/contract/domain/types"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "audit-rise-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

let cachedScan: Awaited<ReturnType<typeof scanRiseCorpus>> | undefined

async function corpusScan() {
  cachedScan ??= await scanRiseCorpus()
  return cachedScan
}

function analysisFor(caseId: string) {
  const result = cachedScan?.results.find((entry) => entry.caseId === caseId)
  if (!result) throw new Error(`corpus case ${caseId} was not scanned`)
  return result.analysis
}

const PROFILE_RULE_IDS = new Set(RISE_PROFILES.flatMap((profile) => profile.checks.map((check) => check.ruleId)))
const UNIVERSAL_RULE_IDS = new Set(RISE_PILLARS.flatMap((pillar) => pillar.checks.map((check) => check.ruleId)))

describe("pillar catalog", () => {
  test("every pillar names checks and existing corpus cases", () => {
    const ids = new Set(RISE_CORPUS.map((entry) => entry.id))
    expect(RISE_PILLARS.map((pillar) => pillar.id)).toEqual([...RISE_PILLAR_IDS])
    for (const pillar of RISE_PILLARS) {
      expect(pillar.checks.length).toBeGreaterThan(0)
      expect(pillar.corpus.length).toBeGreaterThan(0)
      for (const id of pillar.corpus) expect(ids.has(id)).toBe(true)
    }
  })

  test("web, CLI and MCP specifics are never presented as universal", () => {
    const profileOnly = [
      RISE_RULE_IDS.webCookieInsecure,
      RISE_RULE_IDS.webCsrfMissing,
      RISE_RULE_IDS.webCspAbsent,
      RISE_RULE_IDS.cliSecretInArgv,
      RISE_RULE_IDS.cliSecretInLog,
      RISE_RULE_IDS.cliEscapeInjection,
      RISE_RULE_IDS.mcpToolWithoutSchema,
    ]
    for (const ruleId of profileOnly) {
      expect(UNIVERSAL_RULE_IDS.has(ruleId)).toBe(false)
      expect(PROFILE_RULE_IDS.has(ruleId)).toBe(true)
    }
  })

  test("every defect expectation belongs to its pillar or its profile", () => {
    for (const corpusCase of RISE_CORPUS) {
      const pillar = RISE_PILLARS.find((entry) => entry.id === corpusCase.pillar)
      if (!pillar) throw new Error(`unknown pillar for ${corpusCase.id}`)
      const allowed = new Set(pillar.checks.map((check) => check.ruleId))
      if (corpusCase.profile) {
        const profile = RISE_PROFILES.find((entry) => entry.id === corpusCase.profile)
        if (!profile) throw new Error(`unknown profile for ${corpusCase.id}`)
        for (const check of profile.checks) allowed.add(check.ruleId)
      }
      for (const ruleId of corpusCase.expectedRules ?? []) {
        expect(allowed.has(ruleId) ? "allowed" : `unexpected ${ruleId} in ${corpusCase.id}`).toBe("allowed")
      }
    }
  })

  test("every RISE rule is registered in the language-independent catalog", () => {
    const registry = coreRegistry()
    for (const rule of RISE_RULES) expect(registry.get("any", rule.id)?.id).toBe(rule.id)
  })
})

describe("RISE corpus", () => {
  test("clean cases produce no findings (FP=0)", async () => {
    const scan = await corpusScan()
    for (const result of scan.results) {
      const corpusCase = scan.cases.find((entry) => entry.id === result.caseId)
      if (corpusCase?.verdict !== "clean") continue
      expect(result.analysis.findings.map((finding) => finding.ruleId)).toEqual([])
    }
  })

  test("defect cases fire every expected rule", async () => {
    const scan = await corpusScan()
    for (const result of scan.results) {
      const corpusCase = scan.cases.find((entry) => entry.id === result.caseId)
      if (corpusCase?.verdict !== "defect") continue
      const rules = new Set(result.analysis.findings.map((finding) => finding.ruleId))
      for (const ruleId of corpusCase.expectedRules ?? []) {
        expect(rules.has(ruleId) ? "found" : `missing ${ruleId} in ${corpusCase.id}`).toBe("found")
      }
    }
  })

  test("every pillar has both a clean and a defect case", () => {
    for (const pillar of RISE_PILLARS) {
      const cases = RISE_CORPUS.filter((entry) => entry.pillar === pillar.id)
      expect(cases.some((entry) => entry.verdict === "clean")).toBe(true)
      expect(cases.some((entry) => entry.verdict === "defect")).toBe(true)
    }
  })
})

describe("per-pillar evidence", () => {
  for (const pillar of RISE_PILLARS) {
    test(`${pillar.id} — ${pillar.title}`, async () => {
      const scan = await corpusScan()
      const cases = scan.cases.filter((entry) => entry.pillar === pillar.id)
      for (const corpusCase of cases) {
        const result = scan.results.find((entry) => entry.caseId === corpusCase.id)
        if (!result) throw new Error(`no scan for ${corpusCase.id}`)
        const rules = new Set(result.analysis.findings.map((finding) => finding.ruleId))
        if (corpusCase.verdict === "clean") {
          expect(result.analysis.findings).toHaveLength(0)
          continue
        }
        for (const ruleId of corpusCase.expectedRules ?? []) expect(rules.has(ruleId)).toBe(true)
      }
    })
  }

  test("zero-BC: a retained alias is reported and a single shape is clean", async () => {
    await corpusScan()
    const defect = analysisFor("rise-zero-bc-defect")
    expect(defect.findings.some((finding) => finding.ruleId === RISE_RULE_IDS.bcAlias)).toBe(true)
    const clean = analysisFor("rise-zero-bc-clean")
    expect(clean.findings).toHaveLength(0)
  })
})

describe("artifact profiles", () => {
  test("web, CLI and MCP corpus cases are checked profiles", async () => {
    const scan = await corpusScan()
    for (const corpusCase of scan.cases.filter((entry) => entry.profile !== undefined)) {
      const result = scan.results.find((entry) => entry.caseId === corpusCase.id)
      if (!result) throw new Error(`no scan for ${corpusCase.id}`)
      const profile = result.analysis.profiles.find((entry) => entry.id === corpusCase.profile)
      expect(profile?.status).toBe("checked")
      expect((profile?.ranChecks.length ?? 0) > 0).toBe(true)
    }
  })

  test("library, desktop, mobile, data and embedded are explicit scaffolds reporting unchecked", async () => {
    const cases: Array<[string, SourceFile]> = [
      ["library", { path: "package.json", source: JSON.stringify({ name: "sdk", exports: "./index.js" }) }],
      ["desktop", { path: "src-tauri/tauri.conf.json", source: "{}" }],
      ["mobile", { path: "capacitor.config.ts", source: "export const config = {}" }],
      ["data", { path: "data/train.ipynb", source: "{}" }],
      ["embedded", { path: "prj.conf", source: "CONFIG_MAIN_STACK_SIZE=1024" }],
    ]
    for (const [profileId, file] of cases) {
      const analysis = await analyzeRiseFiles([file])
      const profile = analysis.profiles.find((entry) => entry.id === profileId)
      expect(profile?.status).toBe("unchecked")
      expect(profile?.checks).toHaveLength(0)
      expect(profile?.reason).toContain("scaffold")
    }
  })

  test("a project with no artifact profile leaves every profile empty", async () => {
    const root = project({
      "package.json": JSON.stringify({ name: "generic" }),
      "src/app.ts": "export function add(a: number, b: number): number { return a + b }\n",
    })
    const analysis = await runRiseAudit(root)
    expect(analysis.files).toBeGreaterThan(0)
    expect(analysis.profiles.every((profile) => profile.status === "empty")).toBe(true)
    expect(analysis.pillars.find((pillar) => pillar.id === "E")?.status).toBe("checked")
  })
})

describe("report and honesty", () => {
  test("an empty file set never reports a completed check", async () => {
    const analysis = await analyzeRiseFiles([])
    for (const pillar of analysis.pillars) {
      expect(pillar.status).toBe("empty")
      expect(pillar.ranChecks).toHaveLength(0)
    }
    const text = renderRiseSection(analysis).join("\n")
    expect(text).not.toContain("compliant")
  })

  test("a checked pillar always names at least one executed check", async () => {
    const scan = await corpusScan()
    for (const result of scan.results) {
      for (const pillar of result.analysis.pillars) {
        if (pillar.status !== "checked") continue
        expect(pillar.ranChecks.length).toBeGreaterThan(0)
      }
    }
  })

  test("the section renders pillars, profiles and the advisory posture", async () => {
    const scan = await corpusScan()
    const web = scan.results.find((entry) => entry.caseId === "rise-profile-web-clean")
    if (!web) throw new Error("web clean case missing")
    const text = renderRiseSection(web.analysis).join("\n")
    expect(text).toContain("## RISE architecture")
    for (const id of RISE_PILLAR_IDS) expect(text).toContain(`\`${id}\``)
    expect(text).toContain("Artifact profiles")
    for (const profile of RISE_PROFILES) expect(text).toContain(`\`${profile.id}\``)
    expect(text).toContain("Enforcement: advisory")
    expect(text).not.toContain("compliant")
    expect(renderRiseSummary(web.analysis).startsWith("rise:")).toBe(true)
  })

  test("a detected scaffold is printed with its reason", async () => {
    const analysis = await analyzeRiseFiles([{ path: "package.json", source: JSON.stringify({ name: "sdk", exports: "./index.js" }) }])
    const text = renderRiseSection(analysis).join("\n")
    expect(text).toContain("Profiles that are not checked")
    expect(text).toContain("scaffold:")
  })
})

describe("real-tree posture", () => {
  test("every RISE finding in the production source tree is hypothesis-only", async () => {
    const root = resolve(import.meta.dir, "../../../../../..")
    // A bounded production slice keeps the posture guard fast while still
    // covering the tree where the text rules fire (audit, CLI, agent, config).
    const files = listAuditSourceFiles(root)
      .filter((path) => path.startsWith("packages/opencode/src/"))
      .filter((path) => !path.includes("/test/") && !path.includes("/tests/"))
      .map((path) => ({ path, source: readFileSync(join(root, path), "utf-8") }))
    const analysis = await analyzeRiseFiles(files)
    const riseFindings = analysis.findings.filter((finding) => finding.ruleId.startsWith("rise/"))
    for (const finding of riseFindings) {
      const verdict = finding.confidence === "hypothesis" ? "hypothesis" : `${finding.ruleId} at ${finding.path}:${finding.line}`
      expect(verdict).toBe("hypothesis")
    }
  })
})

describe("semantic prompt", () => {
  test("the RISE prompt names every pillar, every profile and the output contract", () => {
    const prompt = readFileSync(
      resolve(import.meta.dir, "../../../../src/nocowboy/audit/semantic/prompts/rise.md"),
      "utf-8",
    )
    for (const token of ["**R — Reliable:**", "**I — Intuitive", "**S — Secure:**", "**E — Efficient:**", "**KISS:**", "**ZERO-BC:**", "**SOLID, honestly:**"]) {
      expect(prompt).toContain(token)
    }
    for (const profile of RISE_PROFILES) expect(prompt).toContain(`**${profile.id}:**`)
    expect(prompt).toContain("RISE is a contract over **properties**")
    expect(prompt).toContain("not its definition")
    expect(prompt).toContain("## Output contract")
    expect(prompt).toContain('"hypothesis"')
  })
})
