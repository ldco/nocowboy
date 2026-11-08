/**
 * RISE clean/defect corpus.
 *
 * The corpus pins two things at once: a clean case proves a check group stays
 * silent on correct code, and a defect case proves the rule actually fires. It
 * lives in JSON (not TypeScript) because the audit scans its own source and a
 * literal `src/app.min.js` or a compatibility-shim marker inside a `.ts` string
 * would be visible to the text detectors.
 *
 * Every case names the pillar it proves and, for a profile case, the artifact
 * profile. The test suite refuses a case whose expected rule belongs to another
 * pillar, so the corpus cannot silently widen a pillar's claim.
 *
 * Pure data plus the in-memory scan seam.
 */

import payload from "./cases.json"
import { analyzeRiseFiles } from "../../../rules/architecture/scan"
import type { RiseAnalysis, RisePillarId, RiseProfileId } from "../../../rules/architecture/types"
import { RISE_PILLAR_IDS } from "../../../rules/architecture/types"

export interface RiseCorpusFile {
  path: string
  source: string
}

export interface RiseCorpusCase {
  id: string
  pillar: RisePillarId
  /** Present for a case that also proves an artifact profile. */
  profile?: RiseProfileId
  verdict: "clean" | "defect"
  files: readonly RiseCorpusFile[]
  /** Rules a defect case must trigger. Required for `verdict: "defect"`. */
  expectedRules?: readonly string[]
  note: string
}

const PROFILE_IDS: ReadonlySet<string> = new Set(["web", "puppetmaster", "cli", "mcp", "library", "desktop", "mobile", "data", "embedded"])
const PILLARS: ReadonlySet<string> = new Set(RISE_PILLAR_IDS)

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} requires a non-empty string`)
  return value
}

function parseFile(value: unknown, where: string): RiseCorpusFile {
  if (!isRecord(value)) throw new Error(`${where} must be an object`)
  return {
    path: nonEmptyString(value.path, `${where}.path`),
    source: nonEmptyString(value.source, `${where}.source`),
  }
}

/** Validate the JSON at load time so a malformed corpus fails loudly. */
export function parseRiseCorpus(value: unknown): RiseCorpusCase[] {
  if (!isRecord(value) || !Array.isArray(value.cases)) throw new Error('RISE corpus requires a "cases" array')
  const seen = new Set<string>()
  return value.cases.map((raw, index) => {
    const where = `RISE corpus case ${index}`
    if (!isRecord(raw)) throw new Error(`${where} must be an object`)
    const id = nonEmptyString(raw.id, `${where}.id`)
    if (seen.has(id)) throw new Error(`duplicate RISE corpus case id "${id}"`)
    seen.add(id)
    const pillar = nonEmptyString(raw.pillar, `${where}.pillar`)
    if (!PILLARS.has(pillar)) throw new Error(`${where}.pillar is invalid: ${pillar}`)
    const verdict = nonEmptyString(raw.verdict, `${where}.verdict`)
    if (verdict !== "clean" && verdict !== "defect") throw new Error(`${where}.verdict is invalid: ${verdict}`)
    if (!Array.isArray(raw.files) || raw.files.length === 0) throw new Error(`${where}.files must not be empty`)
    const expectedRules = raw.expectedRules
    if (verdict === "defect" && (!Array.isArray(expectedRules) || expectedRules.length === 0)) {
      throw new Error(`${where} is a defect case and requires expectedRules`)
    }
    if (expectedRules !== undefined && (!Array.isArray(expectedRules) || expectedRules.some((rule) => typeof rule !== "string"))) {
      throw new Error(`${where}.expectedRules must be a string array`)
    }
    const profile = raw.profile
    if (profile !== undefined) {
      if (typeof profile !== "string") throw new Error(`${where}.profile must be a string`)
      if (!PROFILE_IDS.has(profile)) throw new Error(`${where}.profile is invalid: ${profile}`)
    }
    return {
      id,
      pillar: pillar as RisePillarId,
      verdict,
      ...(profile !== undefined ? { profile: profile as RiseProfileId } : {}),
      files: raw.files.map((file, fileIndex) => parseFile(file, `${where}.files[${fileIndex}]`)),
      ...(expectedRules !== undefined ? { expectedRules: [...(expectedRules as string[])] } : {}),
      note: nonEmptyString(raw.note, `${where}.note`),
    }
  })
}

export const RISE_CORPUS: readonly RiseCorpusCase[] = parseRiseCorpus(payload)

export interface RiseCorpusResult {
  caseId: string
  analysis: RiseAnalysis
}

export interface RiseCorpusScan {
  cases: readonly RiseCorpusCase[]
  results: RiseCorpusResult[]
}

/** Run the shipping in-memory scan over every corpus case. */
export async function scanRiseCorpus(cases: readonly RiseCorpusCase[] = RISE_CORPUS): Promise<RiseCorpusScan> {
  const results: RiseCorpusResult[] = []
  for (const corpusCase of cases) {
    results.push({
      caseId: corpusCase.id,
      analysis: await analyzeRiseFiles(corpusCase.files),
    })
  }
  return { cases, results }
}
