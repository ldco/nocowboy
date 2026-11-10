/**
 * Profile coverage: RISE pillars, PuppetMaster 4 and the NoCowboy artifact
 * profiles, plus the mobile and Rust-GUI hooks the release notes require.
 *
 * A profile is measured the same way a domain is: its corpus must contain a
 * clean and a defect case, and its counters come from the same semantic run.
 * Where a profile's proof is a native artifact (an APK/AAB/IPA, a signed Rust
 * GUI bundle) the gate does not invent a result: the artifact hook records
 * whether one was available, and an unavailable artifact is a skipped
 * measurement, never a pass.
 *
 * Native gates are reported separately from corpus coverage. PM4 declares its
 * gates in the corpus; NoCowboy's gates live in `NOCOWBOY_NATIVE_GATES` and are
 * executed by the release path, not by the corpus. A gate that did not run is
 * listed as skipped with its declared count.
 */

import {
  NOCOWBOY_PROFILES,
  RISE_TAGS,
  SEMANTIC_CORPUS,
  type SemanticCorpusCase,
} from "../semantic/corpus/corpus"
import type { SemanticCorpusRun } from "../semantic/corpus"
import type { SemanticCounters } from "../semantic/corpus/metrics"
import { NOCOWBOY_NATIVE_GATES } from "../stacks/profiles/nocowboy"
import { MOBILE_STACK_IDS } from "../stacks/types"
import {
  stackCorpusMetrics,
  type StackCorpusMetrics,
  type StackCorpusReport,
} from "./stack-corpus"
import type { CorpusCoverageRow, ScopeMetrics } from "./coverage"

/**
 * Pack ids that compose the Rust GUI profile. `rust-gui` is the shared packing
 * profile (a11y, high-DPI, IME, licences, packaging); the per-framework packs
 * are measured individually and aggregated here.
 */
export const RUST_GUI_CORPUS_PACKS: readonly string[] = [
  "dioxus",
  "egui",
  "iced",
  "leptos",
  "rust-gui",
  "slint",
  "tauri",
]

/** The PM4 profile stack label the corpus uses. */
export const PM4_CORPUS_STACK = "puppetmaster-4"

/** NoCowboy artifact profiles that define the harness surface. */
export const HARNESS_PROFILES: ReadonlySet<string> = new Set(["cli-tui", "mcp", "library", "web-ui"])

/** One available-or-not native artifact measurement fed from the audit run. */
export interface ArtifactMeasurement {
  /** `mobile capacitor`, `rust-gui windows`, … */
  scope: string
  /** True when an artifact or a signing/packaging step was found. */
  measured: boolean
  note: string
}

export interface ProfileGateCoverage {
  profile: "pm4" | "nocowboy"
  declared: number
  run: number
  failed: number
  notRun: number
  source: string
}

export interface ProfileCoverageResult {
  rows: CorpusCoverageRow[]
  gates: ProfileGateCoverage[]
  /** Measurements the gate could not take, with the reason. */
  skipped: string[]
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

function addCounters(target: SemanticCounters, source: SemanticCounters): void {
  target.findings += source.findings
  target.falsePositives += source.falsePositives
  target.caughtDefects += source.caughtDefects
  target.escapedDefects += source.escapedDefects
  target.adversarialTotal += source.adversarialTotal
  target.adversarialConfirmed += source.adversarialConfirmed
  target.falseConfirmations += source.falseConfirmations
}

interface Counts extends SemanticCounters {
  cases: number
  cleanCases: number
  defectCases: number
}

function emptyCounts(): Counts {
  return { cases: 0, cleanCases: 0, defectCases: 0, ...emptyCounters() }
}

function aggregate(
  run: SemanticCorpusRun,
  select: (corpusCase: SemanticCorpusCase) => boolean,
): Counts {
  const cases = new Map(SEMANTIC_CORPUS.map((entry) => [entry.id, entry]))
  const counts = emptyCounts()
  for (const result of run.caseResults) {
    const corpusCase = cases.get(result.caseId)
    if (!corpusCase || !select(corpusCase)) continue
    counts.cases += 1
    counts.cleanCases += corpusCase.verdict === "clean" ? 1 : 0
    counts.defectCases += corpusCase.verdict === "defect" ? 1 : 0
    addCounters(counts, result.counters)
  }
  return counts
}

function metricsOf(counts: Counts): ScopeMetrics | null {
  return counts.cases === 0 ? null : stackCorpusMetrics(counts)
}

function profileRow(kind: "profile", target: string, counts: Counts): CorpusCoverageRow {
  const reason =
    counts.cases === 0
      ? "no corpus case"
      : counts.cleanCases === 0
        ? "no clean corpus case"
        : counts.defectCases === 0
          ? "no defect corpus case"
          : ""
  return {
    kind,
    target,
    cases: counts.cases,
    cleanCases: counts.cleanCases,
    defectCases: counts.defectCases,
    status: reason ? "unchecked" : "covered",
    reason,
    metrics: metricsOf(counts),
  }
}

/** Aggregate the pack corpora listed in a profile (mobile, Rust GUI). */
function packAggregate(report: StackCorpusReport, ids: readonly string[]): Counts {
  const counts = emptyCounts()
  for (const id of ids) {
    const pack: StackCorpusMetrics | undefined = report.packs.find((entry) => entry.id === id)
    if (!pack) continue
    counts.cases += pack.cases
    counts.cleanCases += pack.cleanCases
    counts.defectCases += pack.defectCases
    addCounters(counts, pack)
  }
  return counts
}

function gateSkipped(gate: ProfileGateCoverage): string | undefined {
  if (gate.notRun === 0) return undefined
  return `${gate.profile} native gates: ${gate.declared} declared, ${gate.run} run, ${gate.notRun} not run (${gate.source})`
}

/**
 * Build RISE, PM4, NoCowboy, mobile and Rust-GUI coverage plus the native gate
 * rows. `artifacts` carries whatever the audit run could observe; an absent
 * artifact is recorded as skipped.
 */
export function buildProfileCoverage(input: {
  run: SemanticCorpusRun
  stackCorpus: StackCorpusReport
  artifacts?: readonly ArtifactMeasurement[]
}): ProfileCoverageResult {
  const rows: CorpusCoverageRow[] = []

  for (const tag of RISE_TAGS) {
    rows.push(profileRow("profile", `rise:${tag}`, aggregate(input.run, (entry) => entry.profile.rise.includes(tag))))
  }
  for (const profile of NOCOWBOY_PROFILES) {
    rows.push(
      profileRow(
        "profile",
        `nocowboy:${profile}`,
        aggregate(input.run, (entry) => entry.profile.nocowboy.includes(profile)),
      ),
    )
  }
  // The harness self-audit row: the four artifact profiles the NoCowboy release
  // actually ships. They are not implied by the general scan; the row proves the
  // harness's own surfaces are measured.
  rows.push(
    profileRow(
      "profile",
      "harness:self-audit",
      aggregate(input.run, (entry) => entry.profile.nocowboy.some((profile) => HARNESS_PROFILES.has(profile))),
    ),
  )
  rows.push(
    profileRow(
      "profile",
      "profile:pm4",
      aggregate(input.run, (entry) => entry.stack === PM4_CORPUS_STACK),
    ),
  )
  rows.push(
    profileRow(
      "profile",
      "profile:mobile",
      packAggregate(input.stackCorpus, [...MOBILE_STACK_IDS].sort()),
    ),
  )
  rows.push(profileRow("profile", "profile:rust-gui", packAggregate(input.stackCorpus, RUST_GUI_CORPUS_PACKS)))

  const pm4 = input.run.nativeGates
  const gates: ProfileGateCoverage[] = [
    {
      profile: "pm4",
      declared: pm4.run + pm4.notRun,
      run: pm4.run,
      failed: pm4.failed,
      notRun: pm4.notRun,
      source: "corpus cases that declare PM4 gates",
    },
    {
      profile: "nocowboy",
      declared: NOCOWBOY_NATIVE_GATES.length,
      run: 0,
      failed: 0,
      notRun: NOCOWBOY_NATIVE_GATES.length,
      source: "NOCOWBOY_NATIVE_GATES (executed by the release path, not the corpus)",
    },
  ]

  const skipped: string[] = []
  for (const gate of gates) {
    const reason = gateSkipped(gate)
    if (reason) skipped.push(reason)
  }
  for (const artifact of input.artifacts ?? []) {
    if (!artifact.measured) skipped.push(`${artifact.scope}: native artifact not available (${artifact.note})`)
  }

  return { rows, gates, skipped }
}
