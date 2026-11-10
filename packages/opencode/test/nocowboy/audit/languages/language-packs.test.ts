import { describe, expect, test } from "bun:test"
import { isAuditFinding, type AuditFinding } from "../../../../src/nocowboy/audit/finding"
import { CORE_RULES, coreRegistry } from "../../../../src/nocowboy/audit/registry"
import { LANGUAGE_PACK_RULES, PACK_CATALOG, PACK_LANGUAGES } from "../../../../src/nocowboy/audit/languages/catalog"
import { detectLanguages } from "../../../../src/nocowboy/audit/languages/detect"
import {
  createLanguagePackRegistry,
  LanguagePackRegistry,
  scanSource,
  supportedLanguages,
  type LanguagePackLoader,
} from "../../../../src/nocowboy/audit/languages/registry"
import { estimatePackTokens, packRuleId, type LanguagePack } from "../../../../src/nocowboy/audit/languages/types"

async function loadAll(): Promise<LanguagePack[]> {
  const registry = createLanguagePackRegistry()
  return registry.loadDetected(registry.languages())
}

function fixturePath(pack: LanguagePack): string {
  return `fixture.${pack.detection.extensions[0]}`
}

function findingsFor(pack: LanguagePack, ruleId: string, source: string): AuditFinding[] {
  return scanSource(pack, fixturePath(pack), source).filter(
    (finding) => finding.ruleId === packRuleId(pack.language, ruleId),
  )
}

function typeScriptLoader(counts: Record<string, number>): LanguagePackLoader {
  return {
    language: "typescript",
    load: async () => {
      counts.typescript = (counts.typescript ?? 0) + 1
      return (await import("../../../../src/nocowboy/audit/languages/typescript/pack")).typescriptPack
    },
  }
}

function pythonLoader(counts: Record<string, number>): LanguagePackLoader {
  return {
    language: "python",
    load: async () => {
      counts.python = (counts.python ?? 0) + 1
      return (await import("../../../../src/nocowboy/audit/languages/python/pack")).pythonPack
    },
  }
}

function goLoader(counts: Record<string, number>): LanguagePackLoader {
  return {
    language: "go",
    load: async () => {
      counts.go = (counts.go ?? 0) + 1
      return (await import("../../../../src/nocowboy/audit/languages/go/pack")).goPack
    },
  }
}

function countingRegistry() {
  const counts: Record<string, number> = { typescript: 0, python: 0, go: 0 }
  const registry = new LanguagePackRegistry([
    typeScriptLoader(counts),
    pythonLoader(counts),
    goLoader(counts),
  ])
  return { registry, counts }
}

describe("shipped packs", () => {
  test("TypeScript, Python, Go and Rust ship with concrete detection and at least five rules", async () => {
    const packs = await loadAll()
    expect(packs.map((pack) => pack.language)).toEqual(["go", "python", "rust", "shell", "typescript"])
    expect(supportedLanguages()).toEqual(["go", "python", "rust", "shell", "typescript"])
    for (const pack of packs) {
      expect(pack.rules.length).toBeGreaterThanOrEqual(5)
      expect(pack.detection.extensions.length).toBeGreaterThan(0)
      expect(pack.detection.manifests.length).toBeGreaterThan(0)
      expect(pack.parser.parse).toBe(true)
      expect(pack.idioms.length).toBeGreaterThan(0)
      expect(pack.testConventions.length).toBeGreaterThan(0)
      expect(pack.source.trim()).not.toBe("")
      expect(new Set(pack.rules.map((rule) => rule.id)).size).toBe(pack.rules.length)
    }
  })

  test("each pack fits the 1-4k token budget and contributes a real rule count", async () => {
    for (const pack of await loadAll()) {
      const tokens = estimatePackTokens(pack)
      // A pack is a prompt-cost budget, not a size contest: 1k tokens with five
      // runnable rules is a real pack; 4k is the ceiling.
      expect(tokens).toBeGreaterThanOrEqual(1000)
      expect(tokens).toBeLessThanOrEqual(4000)
      expect(pack.rules.length).toBeGreaterThanOrEqual(5)
      expect(pack.rules.length).toBeLessThanOrEqual(8)
    }
  })

  test("the lightweight catalog matches the loaded packs", async () => {
    const packs = await loadAll()
    expect(PACK_CATALOG.map((descriptor) => descriptor.language)).toEqual([...PACK_LANGUAGES])
    for (const descriptor of PACK_CATALOG) {
      const pack = packs.find((entry) => entry.language === descriptor.language)!
      expect(pack.title).toBe(descriptor.title)
      expect(pack.version).toBe(descriptor.version)
      expect(pack.detection).toEqual(descriptor.detection)
      expect(pack.parser).toEqual(descriptor.parser)
      expect(pack.source).toBe(descriptor.source)
      expect(
        pack.rules.map((rule) => ({
          id: rule.id,
          version: rule.version,
          severity: rule.severity,
          detector: rule.detector,
          scope: rule.scope,
          security: rule.security,
        })),
      ).toEqual([...descriptor.rules])
    }
  })

  test("security notes reference real security rules", async () => {
    for (const pack of await loadAll()) {
      const securityRules = pack.rules.filter((rule) => rule.security).map((rule) => rule.id)
      expect(pack.security.map((note) => note.rule).sort()).toEqual([...securityRules].sort())
      for (const note of pack.security) {
        expect(note.threat.trim()).not.toBe("")
        expect(note.control.trim()).not.toBe("")
        expect(pack.rules.some((rule) => rule.id === note.rule)).toBe(true)
      }
    }
  })
})

describe("runnable matchers", () => {
  test("every rule fires on its bad fixture and stays silent on its good fixture", async () => {
    for (const pack of await loadAll()) {
      for (const rule of pack.rules) {
        const bad = findingsFor(pack, rule.id, rule.examples.bad)
        expect(bad.length).toBeGreaterThanOrEqual(1)
        expect(findingsFor(pack, rule.id, rule.examples.good)).toEqual([])
        expect(rule.examples.bad).not.toBe(rule.examples.good)
        expect(typeof rule.match).toBe("function")
        expect(rule.source.trim()).not.toBe("")
        expect(rule.rationale.trim()).not.toBe("")
        expect(rule.fix.trim()).not.toBe("")
      }
    }
  })

  test("findings are contract-valid and carry evidence", async () => {
    for (const pack of await loadAll()) {
      for (const rule of pack.rules) {
        const [finding] = findingsFor(pack, rule.id, rule.examples.bad)
        expect(finding).toBeDefined()
        expect(isAuditFinding(finding!)).toBe(true)
        expect(finding!.id.startsWith("af_")).toBe(true)
        expect(finding!.language).toBe(pack.language)
        expect(finding!.ruleId).toBe(packRuleId(pack.language, rule.id))
        expect(finding!.ruleVersion).toBe(rule.version)
        expect(finding!.severity).toBe(rule.severity)
        expect(finding!.confidence).toBe("confirmed")
        expect(finding!.detector).toBe(rule.detector)
        expect(finding!.line).toBeGreaterThanOrEqual(1)
        expect(finding!.evidence.length).toBeGreaterThanOrEqual(1)
        expect(finding!.message.trim()).not.toBe("")
      }
    }
  })

  test("the same defect dedupes to one stable id across repeated scans", async () => {
    const [pack] = (await loadAll()).filter((entry) => entry.language === "python")
    const rule = pack!.rules[0]!
    const first = findingsFor(pack!, rule.id, rule.examples.bad)
    const second = findingsFor(pack!, rule.id, rule.examples.bad)
    expect(first.map((finding) => finding.id)).toEqual(second.map((finding) => finding.id))
  })
})

describe("on-demand loading", () => {
  test("only the detected language is imported; absent packs cost zero loads", async () => {
    const { registry, counts } = countingRegistry()
    const detection = detectLanguages({ files: ["src/app.ts"], manifests: ["package.json"] })
    expect(detection.languages.map((entry) => entry.language)).toEqual(["typescript"])

    const packs = await registry.loadDetected(detection.languages)
    expect(packs.map((pack) => pack.language)).toEqual(["typescript"])
    expect(counts).toEqual({ typescript: 1, python: 0, go: 0 })
    expect(registry.loadCount("python")).toBe(0)
    expect(registry.loadCount("go")).toBe(0)
    expect(registry.loadedLanguages()).toEqual(["typescript"])
  })

  test("a second request reuses the memoized pack", async () => {
    const { registry, counts } = countingRegistry()
    await registry.loadDetected(["python"])
    await registry.loadDetected(["python"])
    expect(counts.python).toBe(1)
    expect(registry.loadCount("python")).toBe(1)
  })

  test("an unsupported language loads no pack and keeps explicit coverage", async () => {
    const { registry, counts } = countingRegistry()
    const result = await registry.loadProject({ files: ["src/Main.java"], manifests: ["pom.xml"] })
    expect(result.packs).toEqual([])
    expect(result.detection.languages).toEqual([])
    expect(result.detection.unsupported).toEqual([
      { language: "java", reason: "unsupported-language", source: "extension", path: "src/Main.java" },
      { language: "java", reason: "unsupported-language", source: "manifest", path: "pom.xml" },
    ])
    expect(counts).toEqual({ typescript: 0, python: 0, go: 0 })
  })
})

describe("CORE_RULES registration", () => {
  test("pack rules are appended to CORE_RULES without replacing existing entries", () => {
    const expected = PACK_CATALOG.reduce((total, pack) => total + pack.rules.length, 0)
    expect(LANGUAGE_PACK_RULES.length).toBe(expected)
    expect(CORE_RULES.slice(-LANGUAGE_PACK_RULES.length)).toEqual([...LANGUAGE_PACK_RULES])

    const registry = coreRegistry()
    for (const rule of LANGUAGE_PACK_RULES) {
      // The registry is the catalog plus the precision posture, so the catalog
      // fields are a subset. `toMatchObject` asserts exactly that.
      expect(registry.get(rule.language, rule.id)).toMatchObject(rule)
    }
  })

  test("pack rule ids are language-qualified and unique in the core registry", () => {
    const ids = LANGUAGE_PACK_RULES.map((rule) => `${rule.language}\u0000${rule.id}`)
    expect(new Set(ids).size).toBe(ids.length)
    for (const rule of LANGUAGE_PACK_RULES) expect(rule.id.startsWith(`language/${rule.language}/`)).toBe(true)
    expect(coreRegistry().size).toBe(CORE_RULES.length)
  })
})
