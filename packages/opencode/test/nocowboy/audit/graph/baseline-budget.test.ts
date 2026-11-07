import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  AUDIT_BASELINES,
  createBaseline,
  loadBaseline,
  saveBaseline,
  type AuditBaseline,
  type AuditBaselineEntry,
} from "../../../../src/nocowboy/audit/baseline"
import {
  AUDIT_BASELINE_NOTES_PATH,
  assertAnnotatedBaseline,
  evaluateReleaseBudget,
  parseBaselineNotes,
  renderReleaseBudget,
  requireBaselineNote,
  saveBaselineNotes,
  type BaselineNotes,
} from "../../../../src/nocowboy/audit/baseline-notes"
import { runBaselineCommand, type BaselineIO } from "../../../../src/nocowboy/audit/baseline-command"
import { buildShrinkReport, renderShrinkReport } from "../../../../src/nocowboy/audit/shrink-report"
import { finding } from "../fixtures"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(prefix = "audit-budget-"): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function io(): { sink: BaselineIO; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return { sink: { out: (text) => out.push(text), err: (text) => err.push(text) }, out, err }
}

function writeNotes(root: string, json: unknown): string {
  const path = join(root, AUDIT_BASELINE_NOTES_PATH)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(json, null, 2) + "\n", "utf-8")
  return path
}

interface NoteFixture {
  defaults?: Record<string, string>
  rules?: Record<string, Record<string, string>>
  paths?: Record<string, Record<string, string>>
  ids?: Record<string, Record<string, string>>
  budget?: unknown
}

function noteFixture(overrides: NoteFixture = {}): unknown {
  return {
    version: 1,
    ...(overrides.defaults ? { defaults: overrides.defaults } : {}),
    rules: overrides.rules ?? {},
    paths: overrides.paths ?? {},
    ids: overrides.ids ?? {},
    ...(overrides.budget ? { budget: overrides.budget } : {}),
    updates: [],
    prunes: [],
  }
}

const LEGACY_DEFAULT = {
  owner: "test-owner",
  reason: "legacy fixture entry",
  expires: "2027-01-01",
  introduced: "2026-01-01",
}

function writeBaselineFile(root: string, kind: keyof typeof AUDIT_BASELINES, baseline: AuditBaseline): string {
  const path = join(root, AUDIT_BASELINES[kind])
  mkdirSync(dirname(path), { recursive: true })
  saveBaseline(path, baseline)
  return path
}

function entry(overrides: Partial<AuditBaselineEntry> = {}): AuditBaselineEntry {
  return {
    id: "af_00000000000000000000000000000001",
    ruleId: "graph/dead-exports",
    path: "packages/app/src/a.ts",
    ...overrides,
  }
}

describe("baseline notes resolution", () => {
  test("merges id > rule > longest path > defaults field by field", () => {
    const notes = parseBaselineNotes(
      JSON.stringify(
        noteFixture({
          defaults: LEGACY_DEFAULT,
          rules: { "graph/dead-exports": { owner: "rule-owner" } },
          paths: {
            "packages/app": { reason: "path-reason" },
            "packages/app/src": { owner: "deep-owner" },
          },
          ids: { af_00000000000000000000000000000001: { reason: "id-reason" } },
        }),
      ),
    )

    const resolved = requireBaselineNote(entry(), notes)
    // rule beats the path layer for owner; id supplies reason; default supplies expiry.
    expect(resolved.owner).toBe("rule-owner")
    expect(resolved.ownerSource).toBe("rule")
    expect(resolved.reason).toBe("id-reason")
    expect(resolved.reasonSource).toBe("id")
    expect(resolved.expires).toBe("2027-01-01")
    expect(resolved.expiresSource).toBe("default")

    const other = requireBaselineNote(
      entry({ id: "af_00000000000000000000000000000002", ruleId: "other/rule" }),
      notes,
    )
    // The deepest path prefix wins per field; a missing field falls to the next layer.
    expect(other.owner).toBe("deep-owner")
    expect(other.reason).toBe("path-reason")
  })

  test("rejects an entry that resolves to no owner/reason/expiry", () => {
    const notes = parseBaselineNotes(JSON.stringify(noteFixture()))
    expect(() => requireBaselineNote(entry(), notes)).toThrow(/no owner\/reason\/expires/)
    expect(() => assertAnnotatedBaseline(createBaseline([finding()]), notes)).toThrow(/no owner\/reason\/expires/)
  })

  test("rejects a notes store with an empty or malformed annotation", () => {
    expect(() => parseBaselineNotes(JSON.stringify(noteFixture({ defaults: { owner: "", reason: "r", expires: "2027-01-01" } })))).toThrow(
      "must not be empty",
    )
    expect(() =>
      parseBaselineNotes(JSON.stringify(noteFixture({ defaults: { owner: "o", reason: "r", expires: "2027-13-40" } }))),
    ).toThrow("ISO date")
    expect(() =>
      parseBaselineNotes(JSON.stringify({ version: 1, defaults: {}, rules: "nope", paths: {}, ids: {}, updates: [] })),
    ).toThrow("rules must be an object")
  })
})

describe("audit baseline --update requires a reason", () => {
  test("refuses growth without --reason and writes nothing", async () => {
    const root = tempRoot()
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT }))
    const existing = finding({ ruleId: "graph/dead-exports", path: "packages/app/src/old.ts", symbol: "old" })
    const path = writeBaselineFile(root, "graph", createBaseline([existing]))
    const before = readFileSync(path, "utf-8")

    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], update: true },
      sink,
      { scan: async () => [finding({ ruleId: "graph/dead-exports", path: "packages/app/src/new.ts", symbol: "new" })] },
    )

    expect(code).toBe(1)
    expect(err.join("\n")).toContain("--reason")
    expect(readFileSync(path, "utf-8")).toBe(before)
    expect(JSON.parse(readFileSync(join(root, AUDIT_BASELINE_NOTES_PATH), "utf-8")).updates).toEqual([])
  })

  test("accepts growth with --reason for graph, workflow and boundary through one path", async () => {
    const root = tempRoot()
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT }))
    const scans: Record<string, ReturnType<typeof finding>> = {
      graph: finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" }),
      workflow: finding({ ruleId: "language/typescript/ts-throw-literal", path: "packages/app/src/b.ts", symbol: "b" }),
      boundary: finding({ ruleId: "boundary/unvalidated-input", path: "packages/app/src/c.ts", symbol: "c" }),
    }

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph", "workflow", "boundary"], update: true, reason: "new package onboarding" },
      sink,
      { scan: async (kind) => [scans[kind]!] },
    )

    expect(code).toBe(0)
    expect(out.join("\n")).toContain("reason: new package onboarding")
    for (const kind of ["graph", "workflow", "boundary"] as const) {
      const baseline = loadBaseline(join(root, AUDIT_BASELINES[kind]))
      expect(baseline.findings.map((item) => item.id)).toEqual([scans[kind]!.id])
    }
    const notes = JSON.parse(readFileSync(join(root, AUDIT_BASELINE_NOTES_PATH), "utf-8")) as BaselineNotes
    for (const kind of ["graph", "workflow", "boundary"] as const) {
      const recorded = notes.ids[scans[kind]!.id]!
      expect(recorded.owner).toBe("test-owner")
      expect(recorded.reason).toBe("new package onboarding")
      expect(recorded.expires).toBe("2027-01-01")
      expect(recorded.introduced).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    expect(notes.updates.map((update) => update.kind)).toEqual(["graph", "workflow", "boundary"])
    expect(notes.updates.every((update) => update.reason === "new package onboarding")).toBe(true)
  })

  test("refuses growth it cannot annotate with an expiry", async () => {
    const root = tempRoot()
    // Owner is present but no expiry resolves anywhere: the update must be refused.
    writeNotes(root, noteFixture({ defaults: { owner: "test-owner" } }))
    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], update: true, reason: "unexplained growth" },
      sink,
      { scan: async () => [finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" })] },
    )

    expect(code).toBe(1)
    expect(err.join("\n")).toContain("requires an expiry")
    // Nothing was written: the rejection happens before saveBaseline.
    expect(loadBaseline(join(root, AUDIT_BASELINES.graph)).findings).toEqual([])
  })

  test("refuses growth it cannot attribute to an owner", async () => {
    const root = tempRoot()
    // Expiry is present but no owner resolves: a placeholder owner is not ownership.
    writeNotes(root, noteFixture({ defaults: { expires: "2027-01-01" } }))
    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], update: true, reason: "unowned growth" },
      sink,
      { scan: async () => [finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" })] },
    )

    expect(code).toBe(1)
    expect(err.join("\n")).toContain("requires an owner")
    expect(loadBaseline(join(root, AUDIT_BASELINES.graph)).findings).toEqual([])
  })
})

describe("audit baseline validation at load", () => {
  test("rejects an existing baseline entry with no annotation before scanning", async () => {
    const root = tempRoot()
    writeNotes(root, noteFixture())
    writeBaselineFile(root, "graph", createBaseline([finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts" })]))
    let scanned = false
    const { sink, err } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], check: true },
      sink,
      {
        scan: async () => {
          scanned = true
          return []
        },
      },
    )

    expect(code).toBe(1)
    expect(scanned).toBe(false)
    expect(err.join("\n")).toContain("no owner/reason/expires")
  })
})

describe("shrink report", () => {
  test("lists fixed ids, top rules and record ages from the notes store", () => {
    const deadA = finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" })
    const deadB = finding({ ruleId: "graph/dead-exports", path: "packages/app/src/b.ts", symbol: "b" })
    const cycle = finding({ ruleId: "graph/import-cycles", path: "packages/core/src/c.ts", symbol: "c|d" })
    const baseline = createBaseline([deadA, deadB, cycle])
    const notes = parseBaselineNotes(
      JSON.stringify(
        noteFixture({
          defaults: { owner: "core", reason: "legacy", expires: "2027-01-01", introduced: "2026-10-01" },
          rules: {
            "graph/dead-exports": { reason: "public API", expires: "2026-01-01" },
          },
        }),
      ),
    )
    const now = new Date("2026-11-07T00:00:00Z")
    const report = buildShrinkReport({ kind: "graph", baseline, fixedIds: [deadA.id], notes, now })

    expect(report.entries).toBe(3)
    expect(report.fixed.map((item) => item.id)).toEqual([deadA.id])
    expect(report.fixed[0]!.ageDays).toBe(37)
    expect(report.topRules[0]!.ruleId).toBe("graph/dead-exports")
    expect(report.topRules[0]!.count).toBe(2)
    expect(report.topRules[0]!.action).toContain("remove the export")
    expect(report.topAreas[0]).toEqual({ area: "packages/app", count: 2 })
    expect(report.ages.known).toBe(3)
    expect(report.ages.medianDays).toBe(37)
    expect(report.expired.map((item) => item.id).sort()).toEqual([deadA.id, deadB.id].sort())

    const text = renderShrinkReport(report)
    expect(text).toContain("shrink report [graph]")
    expect(text).toContain(deadA.id)
    expect(text).toContain("top rules:")
    expect(text).toContain("age: median 37d")
    expect(text).toContain("expired: 2")
  })

  test("reports missing annotations instead of inventing them", () => {
    const baseline = createBaseline([finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts" })])
    const report = buildShrinkReport({ kind: "graph", baseline, fixedIds: [] })
    expect(report.annotated).toBe(false)
    expect(report.ages.unknown).toBe(1)
    expect(renderShrinkReport(report)).toContain("owner/reason/expiry unavailable")
  })
})

describe("release budget", () => {
  const budget = { release: "1.24.0", detectors: { graph: { start: 100, shrink: 0.1 } } }

  const noScan = async (): Promise<never> => {
    throw new Error("release-check must not scan")
  }

  /** A baseline with 2 graph entries against a target of 1: always over. */
  function overTargetRoot(): string {
    const root = tempRoot()
    const tight = { release: "1.24.0", detectors: { graph: { start: 1, shrink: 0 } } }
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT, budget: tight }))
    writeBaselineFile(
      root,
      "graph",
      createBaseline([
        finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" }),
        finding({ ruleId: "graph/dead-exports", path: "packages/app/src/b.ts", symbol: "b" }),
      ]),
    )
    return root
  }

  test("computes the target and flags a detector over it", () => {
    const within = evaluateReleaseBudget(budget, { graph: 90 }, ["graph"])
    expect(within[0]!.target).toBe(90)
    expect(within[0]!.ok).toBe(true)

    const over = evaluateReleaseBudget(budget, { graph: 91 }, ["graph"])
    expect(over[0]!.ok).toBe(false)
    expect(over[0]!.excess).toBe(1)
    const text = renderReleaseBudget(over)
    expect(text).toContain("release budget 1.24.0")
    expect(text).toContain("FAIL over by 1")
  })

  test("prints the owner, reason, expiry and plan of the target", () => {
    const targeted = {
      release: "1.25.0",
      owner: "nocowboy-core",
      reason: "next 10% ratchet step",
      expires: "2026-12-31",
      plan: ["graph/dead-exports: remove the export or wire a consumer"],
      detectors: { graph: { start: 100, shrink: 0.1 } },
    }
    const text = renderReleaseBudget(evaluateReleaseBudget(targeted, { graph: 90 }, ["graph"]))
    expect(text).toContain("owner nocowboy-core, expires 2026-12-31")
    expect(text).toContain("reason: next 10% ratchet step")
    expect(text).toContain("graph/dead-exports: remove the export or wire a consumer")
  })

  test("--release-check --enforce fails when a tracked baseline is over target and never scans", async () => {
    const root = tempRoot()
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT, budget }))
    const entries = [
      finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" }),
      finding({ ruleId: "graph/dead-exports", path: "packages/app/src/b.ts", symbol: "b" }),
    ]
    // target = ceil(1 * (1 - 0)) = 1, current = 2 -> over.
    writeBaselineFile(root, "graph", createBaseline(entries))
    const tight = { release: "1.24.0", detectors: { graph: { start: 1, shrink: 0 } } }
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT, budget: tight }))

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, enforce: true, releaseVersion: "1.24.0" },
      sink,
      {
        scan: async () => {
          throw new Error("release-check must not scan")
        },
      },
    )

    expect(code).toBe(1)
    expect(out.join("\n")).toContain("FAIL over by 1")
  })

  test("--release-check passes within target", async () => {
    const root = tempRoot()
    writeBaselineFile(root, "graph", createBaseline([finding({ path: "packages/app/src/a.ts" })]))
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT, budget }))
    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, releaseVersion: "1.24.0" },
      sink,
      {
        scan: async () => [],
      },
    )
    expect(code).toBe(0)
    expect(out.join("\n")).toContain("release budget: OK")
  })

  test("an earlier version is not blocked by an over-target baseline", async () => {
    const root = tempRoot()
    const tight = { release: "1.24.0", detectors: { graph: { start: 1, shrink: 0 } } }
    writeNotes(root, noteFixture({ defaults: LEGACY_DEFAULT, budget: tight }))
    writeBaselineFile(
      root,
      "graph",
      createBaseline([
        finding({ ruleId: "graph/dead-exports", path: "packages/app/src/a.ts", symbol: "a" }),
        finding({ ruleId: "graph/dead-exports", path: "packages/app/src/b.ts", symbol: "b" }),
      ]),
    )

    // 1.22.1 is before the 1.24.0 gate: the shrink target is printed for
    // visibility but must NOT block a hotfix on the earlier line.
    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, releaseVersion: "1.22.1" },
      sink,
      {
        scan: async () => {
          throw new Error("release-check must not scan")
        },
      },
    )

    expect(code).toBe(0)
    expect(out.join("\n")).toContain("informational")
    expect(out.join("\n")).toContain("not enforced")
  })

  test("an over-target budget at the target version only informs without --enforce", async () => {
    const root = overTargetRoot()

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, releaseVersion: "1.24.0" },
      sink,
      { scan: noScan },
    )

    expect(code).toBe(0)
    expect(out.join("\n")).toContain("FAIL over by 1")
    expect(out.join("\n")).toContain("informational")
    expect(out.join("\n")).toContain("pass --enforce")
  })

  test("the target release is blocked while over target only when --enforce is passed", async () => {
    const root = overTargetRoot()

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, enforce: true, releaseVersion: "1.24.0" },
      sink,
      { scan: noScan },
    )

    expect(code).toBe(1)
    expect(out.join("\n")).toContain("FAIL over by 1")
  })

  test("an earlier hotfix line stays informational even when --enforce is passed", async () => {
    const root = overTargetRoot()

    for (const releaseVersion of ["1.22.1", "1.23.0"]) {
      const { sink, out } = io()
      const code = await runBaselineCommand(
        { root, kinds: ["graph"], releaseCheck: true, enforce: true, releaseVersion },
        sink,
        { scan: noScan },
      )

      expect(code).toBe(0)
      expect(out.join("\n")).toContain("informational")
      expect(out.join("\n")).toContain("even with --enforce")
    }
  })

  test("--enforce without --release-check is refused", async () => {
    const root = overTargetRoot()

    const { sink, err } = io()
    const code = await runBaselineCommand({ root, kinds: ["graph"], enforce: true }, sink, { scan: noScan })

    expect(code).toBe(1)
    expect(err.join("\n")).toContain("--enforce requires --release-check")
  })

  test("--json separates the version gate from the effective enforcement", async () => {
    const root = overTargetRoot()

    const { sink, out } = io()
    const code = await runBaselineCommand(
      { root, kinds: ["graph"], releaseCheck: true, enforce: true, releaseVersion: "1.24.0", json: true },
      sink,
      { scan: noScan },
    )

    expect(code).toBe(1)
    const parsed = JSON.parse(out.join("\n")) as {
      versionApplies: boolean
      enforce: boolean
      enforced: boolean
      exitCode: number
    }
    expect(parsed.versionApplies).toBe(true)
    expect(parsed.enforce).toBe(true)
    expect(parsed.enforced).toBe(true)
    expect(parsed.exitCode).toBe(1)
  })
})

describe("notes persistence", () => {
  test("saveBaselineNotes sorts keys so regeneration is a stable diff", () => {
    const root = tempRoot()
    const notes: BaselineNotes = {
      version: 1,
      defaults: LEGACY_DEFAULT,
      rules: { "z/rule": { owner: "z" }, "a/rule": { owner: "a" } },
      paths: {},
      ids: {},
      updates: [],
      prunes: [],
    }
    const path = join(root, AUDIT_BASELINE_NOTES_PATH)
    saveBaselineNotes(path, notes)
    const text = readFileSync(path, "utf-8")
    expect(text.indexOf('"a/rule"')).toBeLessThan(text.indexOf('"z/rule"'))
  })
})
