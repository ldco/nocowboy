/**
 * Semantic corpus: known defects, clean cases and pinned false positives.
 *
 * The precision corpus measures deterministic rules. This corpus measures the
 * semantic pass — the part that is only as good as its prompt and model — before
 * a domain is allowed to gate a merge. It is deliberately in JSON for the same
 * reason as `precision/corpus.json`: the audit scans its own source, so a
 * `password: "…"` or an `export const …` inside a TypeScript string would be
 * visible to the deterministic detectors. `.json` is outside every audited
 * extension.
 *
 * One case is one bounded semantic zone. The fixture ships the exact claims the
 * reference semantic agent emits for that zone (`claims`) and the claims that
 * are real defects (`expectedClaims`). A claim that is not expected is a false
 * positive even though it is formally valid — that is how a prompt regression
 * becomes measurable. `knownFalsePositive` marks a clean case whose pinned
 * claim is exactly the false-positive class the verifier must reject.
 *
 * Parsing is strict: an unknown domain or profile, a missing expected claim, a
 * claim outside the zone or a duplicated claim text fails at load time. A
 * malformed corpus must never be silently measured as clean.
 */

import payload from "./cases.json"
import { validateSemanticClaim, type SemanticClaim } from "../validator"

/**
 * Corpus domains. They mirror the routing domains (`audit/routing/domains.ts`)
 * plus `logic`, which has no routing cell of its own. A domain added to the
 * routing registry without a corpus case becomes an explicit quality-gate gap.
 */
export const SEMANTIC_DOMAINS = [
  "security",
  "legal",
  "devops",
  "api-db",
  "code-quality",
  "logic",
  "ui-ux",
  "design",
  "a11y",
  "perf",
  "deps",
  "docs-config",
  "rise",
  "mcp",
] as const
export type SemanticDomain = (typeof SEMANTIC_DOMAINS)[number]

export const RISE_TAGS = ["reliable", "intuitive", "secure", "efficient", "kiss", "zero-bc"] as const
export type RiseTag = (typeof RISE_TAGS)[number]

export const NOCOWBOY_PROFILES = [
  "cli-tui",
  "mcp",
  "library",
  "web-ui",
  "indexing",
  "telemetry",
  "self-audit",
] as const
export type NocowboyProfile = (typeof NOCOWBOY_PROFILES)[number]

export interface SemanticCorpusFile {
  path: string
  source: string
}

export interface SemanticCorpusProfile {
  rise: readonly RiseTag[]
  nocowboy: readonly NocowboyProfile[]
}

/**
 * One native project gate a corpus case exposes. The corpus does not implement
 * the gate; it records the declared script and command and lets an injected
 * runner (the fake in tests, the project's real runner in production) execute
 * it. The shape matches the PuppetMaster 4 runner so the two compose without an
 * adapter once that profile lands.
 */
export interface SemanticNativeGate {
  /** Package script name, e.g. `test:security`. */
  script: string
  /** argv, never a shell string. */
  command: readonly string[]
}

export type SemanticCorpusVerdict = "clean" | "defect"

export interface SemanticCorpusCase {
  /** Stable id; also the subsystem name handed to the semantic runner. */
  id: string
  domain: SemanticDomain
  /** Language pack id; `rust`/`yaml` use a corpus-local pack (see run.ts). */
  language: string
  /** StackPack / framework label: express, fastapi, axum, kubernetes, … */
  stack: string
  verdict: SemanticCorpusVerdict
  files: readonly SemanticCorpusFile[]
  /** Claims the reference semantic agent emits for this zone. */
  claims: readonly SemanticClaim[]
  /** Claim texts that are real defects. Empty for a clean case. */
  expectedClaims: readonly string[]
  profile: SemanticCorpusProfile
  /** A clean case whose pinned claim is a known false-positive class. */
  knownFalsePositive: boolean
  /** Native project gates this case declares, e.g. the PM4 profile gates. */
  nativeGates: readonly SemanticNativeGate[]
  note: string
}

const DOMAINS: ReadonlySet<string> = new Set(SEMANTIC_DOMAINS)
const RISE: ReadonlySet<string> = new Set(RISE_TAGS)
const PROFILES: ReadonlySet<string> = new Set(NOCOWBOY_PROFILES)
const VERDICTS: ReadonlySet<string> = new Set(["clean", "defect"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} requires a non-empty string`)
  return value.trim()
}

function parseFile(value: unknown, where: string): SemanticCorpusFile {
  if (!isRecord(value)) throw new Error(`${where} must be an object`)
  return { path: nonEmptyString(value.path, `${where}.path`), source: nonEmptyString(value.source, `${where}.source`) }
}

function parseStringList(value: unknown, where: string, allowed: ReadonlySet<string>): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`)
  const out: string[] = []
  for (const item of value) {
    const text = nonEmptyString(item, where)
    if (!allowed.has(text)) throw new Error(`${where} has an invalid value: ${text}`)
    if (!out.includes(text)) out.push(text)
  }
  return out
}

function parseProfile(value: unknown, where: string): SemanticCorpusProfile {
  if (value === undefined) return { rise: [], nocowboy: [] }
  if (!isRecord(value)) throw new Error(`${where} must be an object`)
  return {
    rise: parseStringList(value.rise, `${where}.rise`, RISE) as RiseTag[],
    nocowboy: parseStringList(value.nocowboy, `${where}.nocowboy`, PROFILES) as NocowboyProfile[],
  }
}

function parseNativeGates(value: unknown, where: string): SemanticNativeGate[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`)
  const seen = new Set<string>()
  return value.map((raw, index) => {
    const gateWhere = `${where}[${index}]`
    if (!isRecord(raw)) throw new Error(`${gateWhere} must be an object`)
    const script = nonEmptyString(raw.script, `${gateWhere}.script`)
    if (seen.has(script)) throw new Error(`${where} repeats gate script ${script}`)
    seen.add(script)
    if (!Array.isArray(raw.command) || raw.command.length === 0) {
      throw new Error(`${gateWhere}.command must be a non-empty argv array`)
    }
    const command = raw.command.map((item, commandIndex) => nonEmptyString(item, `${gateWhere}.command[${commandIndex}]`))
    return { script, command }
  })
}

/** Validate the JSON at load time so a malformed corpus fails loudly. */
export function parseSemanticCorpus(value: unknown): SemanticCorpusCase[] {
  if (!isRecord(value) || !Array.isArray(value.cases)) {
    throw new Error('semantic corpus requires a "cases" array')
  }
  const seenCases = new Set<string>()
  const seenClaimTexts = new Set<string>()
  return value.cases.map((raw, index) => {
    const where = `semantic corpus case ${index}`
    if (!isRecord(raw)) throw new Error(`${where} must be an object`)
    const id = nonEmptyString(raw.id, `${where}.id`)
    if (seenCases.has(id)) throw new Error(`duplicate semantic corpus case id "${id}"`)
    seenCases.add(id)
    const domain = nonEmptyString(raw.domain, `${where}.domain`)
    if (!DOMAINS.has(domain)) throw new Error(`${where}.domain is invalid: ${domain}`)
    const verdict = nonEmptyString(raw.verdict, `${where}.verdict`)
    if (!VERDICTS.has(verdict)) throw new Error(`${where}.verdict is invalid: ${verdict}`)
    if (!Array.isArray(raw.files) || raw.files.length === 0) throw new Error(`${where}.files must not be empty`)
    const files = raw.files.map((file, fileIndex) => parseFile(file, `${where}.files[${fileIndex}]`))
    const zone = files.map((file) => file.path)

    if (!Array.isArray(raw.claims)) throw new Error(`${where}.claims must be an array`)
    const claims: SemanticClaim[] = raw.claims.map((claim, claimIndex) => {
      const result = validateSemanticClaim(claim, { files: zone })
      if (!result.ok) throw new Error(`${where}.claims[${claimIndex}] is invalid: ${result.problems.join("; ")}`)
      if (seenClaimTexts.has(result.claim.claim)) {
        throw new Error(`${where}.claims[${claimIndex}] repeats a claim text used by another case`)
      }
      seenClaimTexts.add(result.claim.claim)
      return result.claim
    })
    const claimTexts = new Set(claims.map((claim) => claim.claim))

    const expected = raw.expectedClaims
    if (expected !== undefined && (!Array.isArray(expected) || expected.some((item) => typeof item !== "string"))) {
      throw new Error(`${where}.expectedClaims must be a string array`)
    }
    const expectedClaims = (expected ?? []) as string[]
    if (verdict === "defect" && expectedClaims.length === 0) {
      throw new Error(`${where} is a defect case and requires expectedClaims`)
    }
    if (verdict === "clean" && expectedClaims.length > 0) {
      throw new Error(`${where} is a clean case and cannot declare expectedClaims`)
    }
    for (const claim of expectedClaims) {
      if (!claimTexts.has(claim)) throw new Error(`${where}.expectedClaims names a claim the agent never emits: ${claim}`)
    }

    const knownFalsePositive = raw.knownFalsePositive === true
    if (knownFalsePositive && (verdict !== "clean" || claims.length === 0)) {
      throw new Error(`${where}.knownFalsePositive requires a clean case with at least one pinned claim`)
    }

    return {
      id,
      domain: domain as SemanticDomain,
      language: nonEmptyString(raw.language, `${where}.language`).toLowerCase(),
      stack: nonEmptyString(raw.stack, `${where}.stack`),
      verdict: verdict as SemanticCorpusVerdict,
      files,
      claims,
      expectedClaims,
      profile: parseProfile(raw.profile, `${where}.profile`),
      knownFalsePositive,
      nativeGates: parseNativeGates(raw.nativeGates, `${where}.nativeGates`),
      note: nonEmptyString(raw.note, `${where}.note`),
    }
  })
}

export const SEMANTIC_CORPUS: readonly SemanticCorpusCase[] = parseSemanticCorpus(payload)

/** Expected-claim texts keyed by case; the deterministic verifier contract. */
export function expectedClaimSet(cases: readonly SemanticCorpusCase[]): Set<string> {
  return new Set(cases.flatMap((entry) => entry.expectedClaims))
}
