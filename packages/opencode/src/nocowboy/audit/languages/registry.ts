/**
 * On-demand language-pack registry.
 *
 * Only detected languages are loaded. Each pack module is imported through a
 * loader the first time its language is requested, then memoized; a load
 * counter stays observable so tests can prove an absent language costs zero
 * imports. The default loaders are dynamic `import()` calls, so a TypeScript
 * repository never pays for the Python or Go packs.
 *
 * `scanSource` turns a loaded pack into contract-valid `AuditFinding`s. Every
 * rule matcher is runnable code; a pack whose matcher returns nothing on its
 * bad fixture fails the pack test.
 */

import { createFinding, dedupeFindings, type AuditFinding } from "../finding"
import { PACK_CATALOG, PACK_LANGUAGES } from "./catalog"
import {
  defaultConformanceRegistry,
  MissingConformanceSuiteError,
  PackConformanceError,
  type ConformanceRegistry,
} from "./conformance"
import {
  detectLanguages,
  type DetectedLanguage,
  type LanguageDetectionInput,
  type LanguageDetectionResult,
} from "./detect"
import { packRuleId, type LanguagePack } from "./types"

export interface LanguagePackLoader {
  language: string
  load: () => Promise<LanguagePack>
}


function normalize(language: string): string {
  return language.trim().toLowerCase()
}

export class LanguagePackRegistry {
  private readonly loaders = new Map<string, LanguagePackLoader>()
  private readonly pending = new Map<string, Promise<LanguagePack>>()
  private readonly loadCounts = new Map<string, number>()
  private readonly conformance: ConformanceRegistry

  constructor(
    loaders: readonly LanguagePackLoader[] = defaultLanguagePackLoaders(),
    conformance: ConformanceRegistry = defaultConformanceRegistry(),
  ) {
    this.conformance = conformance
    for (const loader of loaders) {
      const language = normalize(loader.language)
      if (!language) throw new Error("pack loader requires a non-empty language")
      if (this.loaders.has(language)) throw new Error(`duplicate language pack loader: ${language}`)
      if (!conformance.has(language)) throw new MissingConformanceSuiteError(language)
      this.loaders.set(language, { language, load: loader.load })
    }
  }

  /** Languages with a loader, sorted. */
  languages(): string[] {
    return [...this.loaders.keys()].sort()
  }

  has(language: string): boolean {
    return this.loaders.has(normalize(language))
  }

  /** Actual module loads for a language; cache hits do not increment. */
  loadCount(language: string): number {
    return this.loadCounts.get(normalize(language)) ?? 0
  }

  /** Languages whose module has been imported, sorted. */
  loadedLanguages(): string[] {
    return [...this.pending.keys()].sort()
  }

  /** Load one pack, or `undefined` when no pack covers the language. */
  async load(language: string): Promise<LanguagePack | undefined> {
    const id = normalize(language)
    const loader = this.loaders.get(id)
    if (!loader) return undefined
    const cached = this.pending.get(id)
    if (cached) return cached
    this.loadCounts.set(id, (this.loadCounts.get(id) ?? 0) + 1)
    const promise = loader.load().then((pack) => {
      if (normalize(pack.language) !== id) {
        throw new Error(`pack loader for ${id} returned language ${pack.language}`)
      }
      const descriptor = PACK_CATALOG.find((entry) => entry.language === id)
      const suite = this.conformance.get(id)
      if (!descriptor || !suite) throw new MissingConformanceSuiteError(id)
      const issues = suite.run({ pack, descriptor })
      if (issues.length > 0) throw new PackConformanceError(id, issues)
      return pack
    })
    this.pending.set(id, promise)
    return promise
  }

  /** Load exactly the detected languages; absent languages are never touched. */
  async loadDetected(detected: readonly DetectedLanguage[] | readonly string[]): Promise<LanguagePack[]> {
    const languages = [
      ...new Set(
        detected.map((entry) => normalize(typeof entry === "string" ? entry : entry.language)).filter((entry) => entry),
      ),
    ].sort()
    const packs: LanguagePack[] = []
    for (const language of languages) {
      const pack = await this.load(language)
      if (pack) packs.push(pack)
    }
    return packs
  }

  /** Detect and load in one call; the detection result carries the coverage. */
  async loadProject(
    input: LanguageDetectionInput,
    known: readonly string[] = this.languages(),
  ): Promise<{ detection: LanguageDetectionResult; packs: LanguagePack[] }> {
    const detection = detectLanguages(input, known)
    const packs = await this.loadDetected(detection.languages)
    return { detection, packs }
  }
}

/** Loaders for the packs that ship today. Dynamic imports keep them lazy. */
export function defaultLanguagePackLoaders(): LanguagePackLoader[] {
  return [
    {
      language: "typescript",
      load: async () => (await import("./typescript/pack")).typescriptPack,
    },
    {
      language: "python",
      load: async () => (await import("./python/pack")).pythonPack,
    },
    {
      language: "go",
      load: async () => (await import("./go/pack")).goPack,
    },
    {
      language: "rust",
      load: async () => (await import("./rust/pack")).rustPack,
    },
    {
      language: "shell",
      load: async () => (await import("./shell/pack")).shellPack,
    },
  ]
}

export function createLanguagePackRegistry(
  loaders: readonly LanguagePackLoader[] = defaultLanguagePackLoaders(),
  conformance: ConformanceRegistry = defaultConformanceRegistry(),
): LanguagePackRegistry {
  return new LanguagePackRegistry(loaders, conformance)
}

/** Canonical language ids that have a pack. */
export function supportedLanguages(): readonly string[] {
  return PACK_LANGUAGES
}

/**
 * Run every rule of a loaded pack over one file.
 *
 * Findings share the `(language, ruleId)` identity; multiple occurrences of the
 * same rule in one file dedupe into one finding with unioned evidence, matching
 * the audit contract's stable-id semantics.
 */
export function scanSource(pack: LanguagePack, path: string, source: string): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const rule of pack.rules) {
    const ruleId = packRuleId(pack.language, rule.id)
    for (const match of rule.match(source)) {
      findings.push(
        createFinding({
          language: pack.language,
          ruleId,
          ruleVersion: rule.version,
          severity: rule.severity,
          confidence: "confirmed",
          detector: rule.detector,
          path,
          line: match.line,
          evidence: [match.evidence],
          repro: `scan ${path} with language pack ${pack.language}/${rule.id}`,
          message: match.message ? `${rule.message}: ${match.message}` : rule.message,
          symbol: match.symbol,
        }),
      )
    }
  }
  return dedupeFindings(findings)
}
