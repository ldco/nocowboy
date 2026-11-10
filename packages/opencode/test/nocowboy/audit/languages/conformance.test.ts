import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import {
  DETECTED_MANIFEST_LANGUAGE,
  PACK_CATALOG,
  PACK_EXTENSION_LANGUAGE,
  PACK_LANGUAGES,
  UNSUPPORTED_LANGUAGE_MANIFESTS,
} from "../../../../src/nocowboy/audit/languages/catalog"
import { BOUNDARY_EXTENSIONS } from "../../../../src/nocowboy/audit/languages/boundary/catalog"
import {
  PACK_CONFORMANCE_SUITE,
  PackConformanceError,
  MissingConformanceSuiteError,
} from "../../../../src/nocowboy/audit/languages/conformance"
import {
  runShippedConformance,
  type ShippedConformanceReport,
} from "../../../../src/nocowboy/audit/languages/conformance-report"
import { detectLanguages, fileLanguage, manifestLanguage } from "../../../../src/nocowboy/audit/languages/detect"
import {
  createLanguagePackRegistry,
  LanguagePackRegistry,
  type LanguagePackLoader,
} from "../../../../src/nocowboy/audit/languages/registry"
import { typescriptPack } from "../../../../src/nocowboy/audit/languages/typescript/pack"

const ROOT = resolve(import.meta.dir, "../../../../../..")

function packLoader(language: string, load: () => Promise<typeof typescriptPack>): LanguagePackLoader {
  return { language, load }
}

function conformanceError(error: unknown): PackConformanceError {
  expect(error).toBeInstanceOf(PackConformanceError)
  return error as PackConformanceError
}

describe("pack conformance suite", () => {
  test("every shipped pack and adapter passes conformance", async () => {
    const report: ShippedConformanceReport = await runShippedConformance({ root: ROOT })
    expect(report.issues).toEqual([])
    expect(report.passed).toBe(true)
    expect(report.packs.map((pack) => pack.language)).toEqual(["go", "python", "rust", "shell", "typescript"])
    expect(report.packs.every((pack) => pack.issues.length === 0)).toBe(true)
    expect(report.adapters.map((adapter) => adapter.id).sort()).toEqual([
      "go-rule-scanner",
      "python-rule-scanner",
      "python-trust-boundary",
      "rust-rule-scanner",
      "shell-rule-scanner",
      "typescript-rule-scanner",
      "typescript-trust-boundary",
    ])
    expect(report.coverage).toEqual([])
  })

  test("each shipped pack passes the suite in isolation", async () => {
    const registry = createLanguagePackRegistry()
    for (const descriptor of PACK_CATALOG) {
      const pack = await registry.load(descriptor.language)
      expect(pack).toBeDefined()
      expect(PACK_CONFORMANCE_SUITE.run({ pack: pack!, descriptor })).toEqual([])
    }
  })

  test("detection uses the catalog as the single source for extensions and manifests", () => {
    const expectedExtensions = PACK_CATALOG.reduce((total, descriptor) => total + descriptor.detection.extensions.length, 0)
    expect(PACK_EXTENSION_LANGUAGE.size).toBe(expectedExtensions)
    expect(PACK_LANGUAGES).toEqual(["go", "python", "rust", "shell", "typescript"])

    for (const descriptor of PACK_CATALOG) {
      for (const extension of descriptor.detection.extensions) {
        expect(PACK_EXTENSION_LANGUAGE.get(extension)).toBe(descriptor.language)
        expect(fileLanguage(`src/conformance.${extension}`)?.language).toBe(descriptor.language)
      }
      for (const manifest of descriptor.detection.manifests) {
        expect(DETECTED_MANIFEST_LANGUAGE[manifest]).toBe(descriptor.language)
        expect(manifestLanguage(`nested/${manifest}`)).toBe(descriptor.language)
      }
    }

    for (const entry of UNSUPPORTED_LANGUAGE_MANIFESTS) {
      for (const manifest of entry.manifests) expect(manifestLanguage(manifest)).toBe(entry.language)
    }
  })

  test("every adapter owns extensions declared by its pack and by the boundary catalog", () => {
    for (const descriptor of PACK_CATALOG) {
      for (const adapter of descriptor.adapters) {
        for (const extension of adapter.extensions) {
          expect(descriptor.detection.extensions).toContain(extension)
        }
        if (adapter.kind === "trust-boundary") {
          const boundary = BOUNDARY_EXTENSIONS[descriptor.language]
          expect(boundary).toBeDefined()
          expect([...adapter.extensions].sort()).toEqual([...boundary!].sort())
          expect(adapter.fixtures.length).toBeGreaterThan(0)
        }
      }
    }
  })

  test("unsupported language coverage is explicit, not silent", () => {
    const result = detectLanguages({ files: ["src/Main.java"], manifests: ["pom.xml"] })
    expect(result.languages).toEqual([])
    expect(result.unsupported).toEqual([
      { language: "java", reason: "unsupported-language", source: "extension", path: "src/Main.java" },
      { language: "java", reason: "unsupported-language", source: "manifest", path: "pom.xml" },
    ])
  })
})

describe("report aggregation", () => {
  test("a broken fixture root reports each adapter issue exactly once", async () => {
    const report = await runShippedConformance({ root: "/tmp" })
    expect(report.passed).toBe(false)
    expect(report.coverage).toEqual([])

    const adapterIssues = report.adapters.flatMap((adapter) => adapter.issues)
    const packIssues = report.packs.flatMap((pack) => pack.issues)
    expect(adapterIssues.length).toBeGreaterThan(0)
    expect(packIssues).toEqual([])

    // The aggregate is the disjoint union of its sources; no issue is copied.
    expect(report.issues).toEqual([...packIssues, ...adapterIssues, ...report.coverage])
    expect(report.issues).toHaveLength(adapterIssues.length)

    const keys = report.issues.map((issue) => `${issue.check}\u0000${issue.language}\u0000${issue.detail}`)
    expect(new Set(keys).size).toBe(keys.length)
    expect(report.issues.filter((issue) => adapterIssues.includes(issue))).toHaveLength(adapterIssues.length)
  })
})

describe("registration gate", () => {
  test("a pack without rules is rejected with an explicit conformance error", async () => {
    const registry = new LanguagePackRegistry([
      packLoader("typescript", async () => ({ ...typescriptPack, rules: [] })),
    ])
    const error = conformanceError(await registry.load("typescript").catch((failure) => failure))
    expect(error.issues.some((issue) => issue.check === "rules" && issue.detail.includes("no rules"))).toBe(true)
  })

  test("a pack without fixtures is rejected with an explicit conformance error", async () => {
    const first = typescriptPack.rules[0]!
    const registry = new LanguagePackRegistry([
      packLoader("typescript", async () => ({
        ...typescriptPack,
        rules: [{ ...first, examples: { bad: "", good: "" } }],
      })),
    ])
    const error = conformanceError(await registry.load("typescript").catch((failure) => failure))
    expect(error.issues.some((issue) => issue.check === "fixtures")).toBe(true)
  })

  test("a loader for a language without a conformance suite is refused at construction", () => {
    expect(
      () =>
        new LanguagePackRegistry([
          packLoader("cobol", async () => ({ ...typescriptPack, language: "cobol" })),
        ]),
    ).toThrow(MissingConformanceSuiteError)
  })

  test("the default loaders cover exactly the catalog languages", () => {
    expect(createLanguagePackRegistry().languages()).toEqual([...PACK_LANGUAGES])
  })
})
