/**
 * Shipped-pack conformance report (the CI gate).
 *
 * Registration (`registry.ts`) runs the conformance suite lazily for every pack
 * it loads. This module is the repository-level gate: it loads every shipped
 * pack through the real registry, checks adapter fixture files on disk, proves
 * that an unsupported language is reported explicitly and returns one report
 * that a test or CLI can fail CI on.
 *
 * It lives beside `conformance.ts`, not inside it, so the registry can import
 * the suite without an import cycle: this module depends on the registry, and
 * the registry depends only on the suite.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { LANGUAGE_CAPABILITIES, NON_CODE_EXTENSIONS } from "../capability"
import { PACK_CATALOG, PACK_LANGUAGES, UNSUPPORTED_LANGUAGE_MANIFESTS, type PackDescriptor } from "./catalog"
import {
  defaultConformanceRegistry,
  MissingConformanceSuiteError,
  PackConformanceError,
  PACK_CONFORMANCE_SUITE_ID,
  PACK_CONFORMANCE_SUITE_VERSION,
  type ConformanceIssue,
} from "./conformance"
import { detectLanguages } from "./detect"

interface PackConformanceReport {
  language: string
  suite: string
  suiteVersion: string
  issues: ConformanceIssue[]
}

interface AdapterConformanceReport {
  id: string
  language: string
  issues: ConformanceIssue[]
}

export interface ShippedConformanceReport {
  passed: boolean
  packs: PackConformanceReport[]
  adapters: AdapterConformanceReport[]
  coverage: ConformanceIssue[]
  issues: ConformanceIssue[]
}

function push(issues: ConformanceIssue[], check: ConformanceIssue["check"], language: string, detail: string): void {
  issues.push({ check, language, detail })
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function readFixture(root: string, path: string): string | undefined {
  const full = join(root, path)
  if (!existsSync(full)) return undefined
  try {
    return readFileSync(full, "utf-8")
  } catch {
    return undefined
  }
}

async function checkAdapterFixtures(
  root: string,
  descriptor: PackDescriptor,
  adapters: AdapterConformanceReport[],
): Promise<void> {
  const boundary = await import("./boundary")
  const unsupported = await import("./boundary/unsupported")

  for (const adapter of descriptor.adapters) {
    const adapterIssues: ConformanceIssue[] = []
    for (const fixture of adapter.fixtures) {
      const bad = readFixture(root, fixture.bad)
      const good = readFixture(root, fixture.good)
      if (bad === undefined) push(adapterIssues, "fixtures", descriptor.language, `missing bad fixture: ${fixture.bad}`)
      if (good === undefined) push(adapterIssues, "fixtures", descriptor.language, `missing good fixture: ${fixture.good}`)
      if (bad === undefined || good === undefined) continue
      const badSites = boundary.analyzeBoundaryFile({ path: fixture.bad, source: bad }).sites
      const goodSites = boundary.analyzeBoundaryFile({ path: fixture.good, source: good }).sites
      if (!badSites.some((site) => !site.validated)) {
        push(adapterIssues, "fixtures", descriptor.language, `adapter ${adapter.id} does not flag ${fixture.bad}`)
      }
      if (goodSites.some((site) => !site.validated)) {
        push(adapterIssues, "fixtures", descriptor.language, `adapter ${adapter.id} flags the good fixture ${fixture.good}`)
      }
    }

    if (adapter.kind === "trust-boundary") {
      const probe = unsupported.detectUnsupportedBoundaries({
        path: "Conformance.java",
        source: "@PostMapping(\"/conformance\")\nvoid handler(@RequestBody String body) {}\n",
      })
      if (!probe.some((entry) => entry.reason === "unsupported-framework")) {
        push(adapterIssues, "coverage", descriptor.language, "no explicit unsupported-framework coverage for Java Spring")
      }
    }

    adapters.push({ id: adapter.id, language: descriptor.language, issues: adapterIssues })
  }
}

function checkUnsupportedCoverage(issues: ConformanceIssue[]): void {
  const unsupportedLanguage = UNSUPPORTED_LANGUAGE_MANIFESTS[0]
  if (!unsupportedLanguage) {
    push(issues, "coverage", "catalog", "catalog declares no unsupported language to prove explicit coverage")
    return
  }
  const manifest = unsupportedLanguage.manifests[0]
  if (!manifest) {
    push(issues, "coverage", unsupportedLanguage.language, "unsupported language declares no manifest")
    return
  }
  const capability = LANGUAGE_CAPABILITIES.find(
    (entry) => entry.language === unsupportedLanguage.language && !NON_CODE_EXTENSIONS.has(entry.extension),
  )
  if (!capability) {
    push(issues, "coverage", unsupportedLanguage.language, "no extension proves the unsupported language")
    return
  }
  const probe = detectLanguages({
    files: [`conformance.${capability.extension}`],
    manifests: [manifest],
  })
  if (
    !probe.unsupported.some(
      (entry) =>
        entry.reason === "unsupported-language" &&
        entry.source === "manifest" &&
        entry.language === unsupportedLanguage.language,
    )
  ) {
    push(issues, "coverage", unsupportedLanguage.language, "an unsupported manifest was not reported explicitly")
  }
  if (probe.languages.some((entry) => entry.language === unsupportedLanguage.language)) {
    push(issues, "coverage", unsupportedLanguage.language, "an unsupported language was reported as covered")
  }
  if (
    !probe.unsupported.some(
      (entry) =>
        entry.reason === "unsupported-language" &&
        entry.source === "extension" &&
        entry.language === capability.language,
    )
  ) {
    push(issues, "coverage", capability.language, "an unsupported extension was not reported explicitly")
  }
}

/**
 * Load every shipped pack through the real registry (so registration is gated),
 * run the conformance suite, check adapter fixtures on disk and prove that an
 * unsupported language is reported explicitly.
 */
export async function runShippedConformance(options: { root: string }): Promise<ShippedConformanceReport> {
  const { defaultLanguagePackLoaders, LanguagePackRegistry } = await import("./registry")
  const conformance = defaultConformanceRegistry()
  const registry = new LanguagePackRegistry(defaultLanguagePackLoaders(), conformance)
  const packs: PackConformanceReport[] = []
  const adapters: AdapterConformanceReport[] = []
  const coverage: ConformanceIssue[] = []

  const loaderLanguages = registry.languages()
  if (!sameStrings(loaderLanguages, [...PACK_LANGUAGES].sort())) {
    push(
      coverage,
      "catalog",
      "catalog",
      `pack loaders [${loaderLanguages.join(", ")}] do not match the catalog [${[...PACK_LANGUAGES].join(", ")}]`,
    )
  }

  for (const descriptor of PACK_CATALOG) {
    const suite = conformance.get(descriptor.language)
    if (!suite) {
      packs.push({
        language: descriptor.language,
        suite: PACK_CONFORMANCE_SUITE_ID,
        suiteVersion: PACK_CONFORMANCE_SUITE_VERSION,
        issues: [
          {
            check: "registry",
            language: descriptor.language,
            detail: new MissingConformanceSuiteError(descriptor.language).message,
          },
        ],
      })
      continue
    }

    let issues: ConformanceIssue[] = []
    try {
      const pack = await registry.load(descriptor.language)
      if (!pack) {
        push(issues, "registry", descriptor.language, "no loader registered for a catalog language")
      } else {
        issues = suite.run({ pack, descriptor })
      }
    } catch (error) {
      if (error instanceof PackConformanceError) issues = [...error.issues]
      else if (error instanceof MissingConformanceSuiteError) {
        push(issues, "registry", descriptor.language, error.message)
      } else {
        push(issues, "registry", descriptor.language, error instanceof Error ? error.message : String(error))
      }
    }
    packs.push({ language: descriptor.language, suite: suite.id, suiteVersion: suite.version, issues })
    await checkAdapterFixtures(options.root, descriptor, adapters)
  }

  checkUnsupportedCoverage(coverage)

  const issues = [...packs.flatMap((pack) => pack.issues), ...adapters.flatMap((adapter) => adapter.issues), ...coverage]
  return { passed: issues.length === 0, packs, adapters, coverage, issues }
}
