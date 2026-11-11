import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { runQualityGate } from "@/cli/cmd/audit"
import { DEFAULT_QUALITY_TARGETS } from "@/nocowboy/audit/quality-gate"
import {
  QualityBaselineError,
  compareQualityBaseline,
  createFileQualityBaselineStore,
  createMemoryQualityBaselineStore,
  createQualityRecord,
  evaluateReleaseQualityGate,
  parseQualityBaseline,
  qualityBaselineId,
  qualityBaselinePath,
  recordQualityBaseline,
  serializeQualityBaseline,
  type QualityBaselineRecord,
} from "@/nocowboy/audit/quality-gate"
import { measureStackCorpus, type StackCorpusMetrics } from "@/nocowboy/audit/quality-gate/stack-corpus"
import { runSemanticCorpus } from "@/nocowboy/audit/semantic/corpus"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "quality-trend-"))
  roots.push(root)
  return root
}

function silent() {
  return { out: () => {}, err: () => {} }
}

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

function baseline(overrides: { precision?: number; recall?: number; fpsr?: number } = {}): QualityBaselineRecord {
  const payload: Omit<QualityBaselineRecord, "id"> = {
    targets: DEFAULT_QUALITY_TARGETS,
    overall: {
      kind: "overall",
      target: "overall",
      cases: 10,
      cleanCases: 5,
      defectCases: 5,
      precision: overrides.precision ?? 0.9,
      recall: overrides.recall ?? 0.9,
      fpsr: overrides.fpsr ?? 0.1,
    },
    scopes: [],
    gaps: [],
  }
  return { id: qualityBaselineId(payload), ...payload }
}

describe("quality trend record", () => {
  test("writes and reads the baseline through the file store", () => {
    const root = project()
    const path = qualityBaselinePath(root)
    const store = createFileQualityBaselineStore(path)
    expect(store.load()).toEqual([])
    recordQualityBaseline(store, baseline())
    expect(existsSync(path)).toBe(true)
    const loaded = createFileQualityBaselineStore(path).load()
    expect(loaded).toHaveLength(1)
    expect(readFileSync(path, "utf-8")).toBe(serializeQualityBaseline(loaded))
  })

  test("an identical measurement is idempotent", () => {
    const store = createMemoryQualityBaselineStore()
    const record = baseline()
    const first = recordQualityBaseline(store, record)
    const second = recordQualityBaseline(store, record)
    expect(first.appended).toBe(true)
    expect(second.appended).toBe(false)
    expect(store.load()).toHaveLength(1)
  })

  test("a worse run is a regression; a better one is not", () => {
    const previous = baseline({ precision: 0.9, recall: 0.9, fpsr: 0.1 })
    const worse = baseline({ precision: 0.5, recall: 0.9, fpsr: 0.2 })
    expect(
      compareQualityBaseline(worse, previous)
        .regressions.map((entry) => entry.metric)
        .sort()
        .join(","),
    ).toBe("fpsr,precision")
    const better = baseline({ precision: 0.99, recall: 0.99, fpsr: 0.01 })
    expect(compareQualityBaseline(better, previous).regressions).toEqual([])
  })

  test("a scope that loses its corpus is a coverage regression", () => {
    const previous: QualityBaselineRecord = {
      ...baseline(),
      scopes: [
        { kind: "stack", target: "express", cases: 4, cleanCases: 2, defectCases: 2, precision: 1, recall: 1, fpsr: 0 },
      ],
    }
    const current: QualityBaselineRecord = {
      ...baseline(),
      scopes: [
        { kind: "stack", target: "express", cases: 0, cleanCases: 0, defectCases: 0, precision: null, recall: null, fpsr: null },
      ],
    }
    const comparison = compareQualityBaseline(current, previous)
    expect(comparison.coverageRegressions).toContain("stack:express: covered before, now a gap")
  })

  test("a malformed baseline is rejected, not partially trusted", () => {
    expect(() => parseQualityBaseline("not json")).toThrow(QualityBaselineError)
    expect(() =>
      parseQualityBaseline(JSON.stringify({ version: 2, runs: [] })),
    ).toThrow(/unsupported quality baseline version/)
    expect(() =>
      parseQualityBaseline(
        JSON.stringify({
          version: 1,
          runs: [
            {
              id: "qg_0000000000000000",
              targets: DEFAULT_QUALITY_TARGETS,
              overall: { kind: "overall", target: "overall", cases: 0, cleanCases: 0, defectCases: 0, precision: 0.5, recall: null, fpsr: null },
              scopes: [],
              gaps: [],
            },
          ],
        }),
      ),
    ).toThrow(/metrics without a corpus/)
  })

  test("the CLI records the baseline and a pre-seeded worse baseline blocks", async () => {
    const root = project()
    expect(await runQualityGate({ root }, silent())).toBe(0)
    const path = qualityBaselinePath(root)
    const runs = createFileQualityBaselineStore(path).load()
    expect(runs).toHaveLength(1)
    expect(runs[0]?.gaps).toEqual([])

    // A second identical run must not grow the artifact.
    expect(await runQualityGate({ root }, silent())).toBe(0)
    expect(createFileQualityBaselineStore(path).load()).toHaveLength(1)

    // Seed a perfect baseline: the current run is worse, so the gate blocks.
    const seededRoot = project()
    const seededPath = qualityBaselinePath(seededRoot)
    mkdirSync(dirname(seededPath), { recursive: true })
    writeFileSync(seededPath, serializeQualityBaseline([baseline({ precision: 1, recall: 1, fpsr: 0 })]))
    const out: string[] = []
    const code = await runQualityGate({ root: seededRoot }, { out: (text) => out.push(text), err: (text) => out.push(text) })
    expect(code).toBe(1)
    expect(out.join("\n")).toContain("regression:")
  })

  test("a regressed run never moves the bar: the same run keeps failing", async () => {
    // FINDING 1 regression: the artifact must keep the last ACCEPTED bar. A
    // rejected run that was appended anyway would be the next run's comparison
    // point, so the identical regressed run would "pass" on the second attempt.
    const root = project()
    const path = qualityBaselinePath(root)
    mkdirSync(dirname(path), { recursive: true })
    const seeded = serializeQualityBaseline([baseline({ precision: 1, recall: 1, fpsr: 0 })])
    writeFileSync(path, seeded)

    const first: string[] = []
    expect(
      await runQualityGate({ root }, { out: (text) => first.push(text), err: (text) => first.push(text) }),
    ).toBe(1)
    expect(first.join("\n")).toContain("regression:")
    // The rejected run is not recorded and must not rewrite the artifact.
    expect(readFileSync(path, "utf-8")).toBe(seeded)

    const second: string[] = []
    expect(
      await runQualityGate({ root }, { out: (text) => second.push(text), err: (text) => second.push(text) }),
    ).toBe(1)
    expect(second.join("\n")).toContain("regression:")
    expect(readFileSync(path, "utf-8")).toBe(seeded)
    expect(createFileQualityBaselineStore(path).load()).toHaveLength(1)
  })

  test("the gate records a gap as incomplete, never as a pass", async () => {
    const root = project()
    const run = await runSemanticCorpus()
    const stacks = await measureStackCorpus()
    const broken = {
      ...stacks,
      packs: stacks.packs.map((pack) => (pack.id === "express" ? zeroPack("express") : pack)),
    }
    const result = evaluateReleaseQualityGate({ run, stackCorpus: broken })
    expect(result.status).toBe("incomplete")
    const record = createQualityRecord(result)
    expect(record.gaps).toContain("stack express: no corpus case")
  })
})
