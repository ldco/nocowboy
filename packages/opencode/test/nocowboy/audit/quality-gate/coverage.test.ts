import { beforeAll, describe, expect, test } from "bun:test"
import {
  REQUIRED_CORPUS_DOMAINS,
  buildCorpusCoverage,
  buildDomainCoverage,
} from "@/nocowboy/audit/quality-gate/coverage"
import { buildProfileCoverage, RUST_GUI_CORPUS_PACKS } from "@/nocowboy/audit/quality-gate/profiles"
import { measureStackCorpus, type StackCorpusMetrics, type StackCorpusReport } from "@/nocowboy/audit/quality-gate/stack-corpus"
import { NOCOWBOY_PROFILES, RISE_TAGS } from "@/nocowboy/audit/semantic/corpus/corpus"
import { runSemanticCorpus, type SemanticCorpusRun } from "@/nocowboy/audit/semantic/corpus"
import { implementedStackIds } from "@/nocowboy/audit/stacks/catalog"
import { MOBILE_STACK_IDS } from "@/nocowboy/audit/stacks/types"

let run: SemanticCorpusRun
let stacks: StackCorpusReport

beforeAll(async () => {
  run = await runSemanticCorpus()
  stacks = await measureStackCorpus()
})

function zeroPack(id: string): StackCorpusMetrics {
  return {
    id,
    rules: 0,
    cases: 0,
    cleanCases: 0,
    defectCases: 0,
    findings: 0,
    falsePositives: 0,
    caughtDefects: 0,
    escapedDefects: 0,
    adversarialTotal: 0,
    adversarialConfirmed: 0,
    falseConfirmations: 0,
    ok: false,
    problems: ["no clean corpus case"],
  }
}

describe("corpus coverage", () => {
  test("every required domain has a clean and a defect case", () => {
    const rows = buildDomainCoverage(run)
    expect(rows.map((row) => row.target)).toEqual([...REQUIRED_CORPUS_DOMAINS])
    for (const row of rows) {
      expect(row.status).toBe("covered")
      expect(row.cleanCases).toBeGreaterThan(0)
      expect(row.defectCases).toBeGreaterThan(0)
      expect(row.metrics).not.toBeNull()
    }
    expect(REQUIRED_CORPUS_DOMAINS).toContain("ui-ux")
    expect(REQUIRED_CORPUS_DOMAINS).toContain("logic")
  })

  test("every implemented StackPack is measured from its own corpus", () => {
    expect(stacks.packs.map((pack) => pack.id).sort()).toEqual(implementedStackIds())
    expect(stacks.missing).toEqual([])
    expect(stacks.unimplemented.length).toBeGreaterThan(0)
    for (const pack of stacks.packs) {
      expect(pack.cases).toBeGreaterThanOrEqual(2)
      expect(pack.cleanCases).toBeGreaterThan(0)
      expect(pack.defectCases).toBeGreaterThan(0)
      expect(pack.ok).toBe(true)
      expect(pack.findings).toBeGreaterThan(0)
    }
    expect(stacks.totals.caughtDefects).toBe(stacks.totals.adversarialTotal)
    expect(stacks.totals.escapedDefects).toBe(0)
    expect(stacks.totals.falsePositives).toBe(0)
  })

  test("the composed model covers domains, packs and profiles", () => {
    const profiles = buildProfileCoverage({ run, stackCorpus: stacks })
    const coverage = buildCorpusCoverage({ run, stackCorpus: stacks, profiles: profiles.rows })
    expect(coverage.gaps).toEqual([])
    expect(coverage.ok).toBe(true)
    expect(coverage.domains.length).toBe(REQUIRED_CORPUS_DOMAINS.length)
    expect(coverage.stacks.length).toBe(implementedStackIds().length)
  })

  test("RISE, PM4, NoCowboy, mobile and Rust GUI profiles have clean and defect corpora", () => {
    const profiles = buildProfileCoverage({ run, stackCorpus: stacks })
    const byTarget = new Map(profiles.rows.map((row) => [row.target, row]))
    for (const tag of RISE_TAGS) {
      const row = byTarget.get(`rise:${tag}`)
      expect(row?.status).toBe("covered")
      expect(row?.cleanCases).toBeGreaterThan(0)
      expect(row?.defectCases).toBeGreaterThan(0)
    }
    for (const profile of NOCOWBOY_PROFILES) {
      expect(byTarget.get(`nocowboy:${profile}`)?.status).toBe("covered")
    }
    expect(byTarget.get("harness:self-audit")?.status).toBe("covered")
    expect(byTarget.get("harness:self-audit")?.defectCases).toBeGreaterThan(0)
    expect(byTarget.get("profile:pm4")?.status).toBe("covered")
    expect(byTarget.get("profile:mobile")?.status).toBe("covered")
    expect(byTarget.get("profile:rust-gui")?.status).toBe("covered")
    for (const id of MOBILE_STACK_IDS) {
      expect(stacks.packs.find((pack) => pack.id === id)?.defectCases).toBeGreaterThan(0)
    }
    for (const id of RUST_GUI_CORPUS_PACKS) {
      expect(stacks.packs.find((pack) => pack.id === id)?.defectCases).toBeGreaterThan(0)
    }
  })

  test("native gates are reported declared/run/not-run, never silently clean", () => {
    const profiles = buildProfileCoverage({ run, stackCorpus: stacks })
    const pm4 = profiles.gates.find((gate) => gate.profile === "pm4")
    expect(pm4?.declared).toBe(7)
    expect(pm4?.notRun).toBe(7)
    const nocowboy = profiles.gates.find((gate) => gate.profile === "nocowboy")
    expect(nocowboy?.declared).toBeGreaterThan(0)
    expect(nocowboy?.notRun).toBe(nocowboy?.declared)
    expect(profiles.skipped.some((entry) => entry.includes("pm4 native gates"))).toBe(true)
    expect(profiles.skipped.some((entry) => entry.includes("nocowboy native gates"))).toBe(true)
  })

  test("a pack without a corpus is a gap, not a clean row", () => {
    const broken: StackCorpusReport = {
      ...stacks,
      packs: stacks.packs.map((pack) => (pack.id === "express" ? zeroPack("express") : pack)),
    }
    const profiles = buildProfileCoverage({ run, stackCorpus: broken })
    const coverage = buildCorpusCoverage({ run, stackCorpus: broken, profiles: profiles.rows })
    const express = coverage.stacks.find((row) => row.target === "express")
    expect(express?.status).toBe("unchecked")
    expect(express?.metrics).toBeNull()
    expect(coverage.gaps).toContain("stack express: no corpus case")
    expect(coverage.ok).toBe(false)
  })
})
