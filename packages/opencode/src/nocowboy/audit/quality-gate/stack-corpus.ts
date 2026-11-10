/**
 * Per-StackPack corpus measurement.
 *
 * Every implemented pack ships a corpus: clean cases that must stay silent and
 * defect cases that name the rules and paths they expect. Conformance already
 * refuses a pack whose corpus is empty or whose matcher disagrees with it; this
 * module turns the same corpus into the numbers the release gate needs.
 *
 * Nothing here is a constant. The counters come from running `scanStack` — the
 * function production uses — over the pack's own fixtures:
 *
 *   findings        produced findings across every case
 *   falsePositives  produced where the corpus expected none (or the wrong rule)
 *   caughtDefects   expected (rule, path) pairs the pack produced
 *   escapedDefects  expected pairs the pack missed
 *   adversarial*    expected pairs, because each pair is a known defect probe
 *
 * A pack whose module cannot load is not measured and is reported as missing;
 * a catalogue entry marked `implemented: false` has no pack and therefore no
 * corpus by definition. Both are named, never counted as clean.
 */

import { implementedStackIds, STACK_CATALOG } from "../stacks/catalog"
import { createStackPackRegistry, type StackPackRegistry } from "../stacks/registry"
import { scanStack } from "../stacks/scan"
import { stackRuleId, type StackPack } from "../stacks/types"
import {
  deriveSemanticMetrics,
  type SemanticCaseCounts,
  type SemanticCounters,
} from "../semantic/corpus/metrics"

export interface StackCorpusMetrics extends SemanticCounters, SemanticCaseCounts {
  /** Pack id, equal to the catalogue id. */
  id: string
  /** Rule count the pack declares; a pack with zero rules cannot measure. */
  rules: number
  /** The corpus is complete and the pack agrees with it. */
  ok: boolean
  /** Why the pack is not measurable; empty for a sound corpus. */
  problems: string[]
}

export interface StackCorpusReport {
  /** One row per implemented pack, sorted by id. */
  packs: StackCorpusMetrics[]
  /** Implemented catalogue ids whose pack module could not be loaded. */
  missing: string[]
  /** Catalogue entries declared but not implemented; no corpus by definition. */
  unimplemented: string[]
  /** Sum across every measured pack. */
  totals: SemanticCounters & SemanticCaseCounts
  /** P2 local discovery errors, when a root was supplied. */
  errors: Array<{ id: string; message: string }>
}

export interface StackCorpusOptions {
  /** Ids to measure; defaults to every implemented catalogue entry. */
  ids?: readonly string[]
  /**
   * Registry seam. Production builds the shipped registry; tests may inject a
   * registry built from fixtures. Omitted means the shipped packs.
   */
  registry?: Pick<StackPackRegistry, "load" | "ids" | "discoveryErrors">
  /** Repository root for P2 local packs; the release gate passes its root. */
  root?: string
}

function emptyCounters(): SemanticCounters {
  return {
    findings: 0,
    falsePositives: 0,
    caughtDefects: 0,
    escapedDefects: 0,
    adversarialTotal: 0,
    adversarialConfirmed: 0,
    falseConfirmations: 0,
  }
}

function findingKey(ruleId: string, path: string): string {
  return `${ruleId}\u0000${path}`
}

/** Run one pack's corpus and derive its counters. Pure apart from `scanStack`. */
export function measureStackPack(pack: StackPack): StackCorpusMetrics {
  const counters = emptyCounters()
  const problems: string[] = []
  let cleanCases = 0
  let defectCases = 0

  if (pack.corpus.clean.length === 0) problems.push("no clean corpus case")
  if (pack.corpus.defect.length === 0) problems.push("no defect corpus case")

  for (const corpusCase of pack.corpus.clean) {
    cleanCases += 1
    if (corpusCase.files.length === 0) {
      problems.push(`clean case ${corpusCase.id} has no files`)
      continue
    }
    const produced = scanStack(pack, corpusCase.files)
    counters.findings += produced.length
    counters.falsePositives += produced.length
    counters.falseConfirmations += produced.filter((finding) => finding.confidence === "confirmed").length
    if (produced.length > 0) {
      problems.push(`clean case ${corpusCase.id} produced ${produced.length} finding(s)`)
    }
  }

  for (const corpusCase of pack.corpus.defect) {
    defectCases += 1
    if (corpusCase.files.length === 0) {
      problems.push(`defect case ${corpusCase.id} has no files`)
      continue
    }
    if (corpusCase.expected.length === 0) {
      problems.push(`defect case ${corpusCase.id} expects no rule`)
      continue
    }
    const produced = scanStack(pack, corpusCase.files)
    const producedKeys = new Map(produced.map((finding) => [findingKey(finding.ruleId, finding.path), finding]))
    const expectedKeys = new Set(
      corpusCase.expected.map((entry) => findingKey(stackRuleId(pack.id, entry.ruleId), entry.path)),
    )
    counters.findings += produced.length
    counters.adversarialTotal += expectedKeys.size
    for (const key of expectedKeys) {
      if (producedKeys.has(key)) {
        counters.caughtDefects += 1
        counters.adversarialConfirmed += 1
      } else {
        counters.escapedDefects += 1
        problems.push(`defect case ${corpusCase.id} did not produce ${key.replace("\u0000", " on ")}`)
      }
    }
    for (const [key, finding] of producedKeys) {
      if (expectedKeys.has(key)) continue
      counters.falsePositives += 1
      if (finding.confidence === "confirmed") counters.falseConfirmations += 1
      problems.push(`defect case ${corpusCase.id} produced unexpected ${key.replace("\u0000", " on ")}`)
    }
  }

  return {
    id: pack.id,
    rules: pack.rules.length,
    cases: cleanCases + defectCases,
    cleanCases,
    defectCases,
    ...counters,
    ok: problems.length === 0,
    problems,
  }
}

function addCounters(target: SemanticCounters, source: SemanticCounters): void {
  target.findings += source.findings
  target.falsePositives += source.falsePositives
  target.caughtDefects += source.caughtDefects
  target.escapedDefects += source.escapedDefects
  target.adversarialTotal += source.adversarialTotal
  target.adversarialConfirmed += source.adversarialConfirmed
  target.falseConfirmations += source.falseConfirmations
}

/** Measure every implemented pack; a pack that cannot load becomes a gap. */
export async function measureStackCorpus(options: StackCorpusOptions = {}): Promise<StackCorpusReport> {
  const registry = options.registry ?? createStackPackRegistry(options.root ? { root: options.root } : {})
  const ids = [...new Set(options.ids ?? implementedStackIds())].sort()
  const packs: StackCorpusMetrics[] = []
  const missing: string[] = []

  for (const id of ids) {
    let pack: StackPack | undefined
    try {
      pack = await registry.load(id)
    } catch (error) {
      missing.push(id)
      packs.push({
        id,
        rules: 0,
        cases: 0,
        cleanCases: 0,
        defectCases: 0,
        ...emptyCounters(),
        ok: false,
        problems: [`pack failed to load: ${error instanceof Error ? error.message : String(error)}`],
      })
      continue
    }
    if (!pack) {
      missing.push(id)
      packs.push({
        id,
        rules: 0,
        cases: 0,
        cleanCases: 0,
        defectCases: 0,
        ...emptyCounters(),
        ok: false,
        problems: ["implemented in the catalogue but no pack module is registered"],
      })
      continue
    }
    packs.push(measureStackPack(pack))
  }

  const totals: SemanticCounters & SemanticCaseCounts = {
    cases: 0,
    cleanCases: 0,
    defectCases: 0,
    ...emptyCounters(),
  }
  for (const pack of packs) {
    totals.cases += pack.cases
    totals.cleanCases += pack.cleanCases
    totals.defectCases += pack.defectCases
    addCounters(totals, pack)
  }

  return {
    packs,
    missing,
    unimplemented: STACK_CATALOG.filter((entry) => !entry.implemented)
      .map((entry) => entry.id)
      .sort(),
    totals,
    errors: registry.discoveryErrors ? [...registry.discoveryErrors()] : [],
  }
}

/** Precision/recall/FPSR for one pack, derived from its corpus counters. */
export function stackCorpusMetrics(stats: SemanticCounters): {
  precision: number | null
  recall: number | null
  fpsr: number | null
  der: number | null
  adr: number | null
} {
  const metrics = deriveSemanticMetrics(stats)
  return {
    precision: metrics.fpsr.value === null ? null : 1 - metrics.fpsr.value,
    recall: metrics.der.value === null ? null : 1 - metrics.der.value,
    fpsr: metrics.fpsr.value,
    der: metrics.der.value,
    adr: metrics.adr.value,
  }
}
