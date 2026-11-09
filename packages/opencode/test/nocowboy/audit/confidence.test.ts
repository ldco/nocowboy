import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  confidenceSections,
  gatingFindings,
  isGatingFinding,
  renderConfidenceSections,
  splitByConfidence,
} from "../../../src/nocowboy/audit/confidence"
import { runPromote, runReport } from "../../../src/cli/cmd/audit"
import { writeBaseline } from "../../../src/nocowboy/audit/baseline"
import { evaluateRatchet } from "../../../src/nocowboy/audit/ratchet"
import { promoteConfirmedFindings } from "../../../src/nocowboy/audit/tickets"
import { renderWorkflowText, runAuditWorkflow } from "../../../src/nocowboy/audit/workflow"
import type { SemanticAgent } from "../../../src/nocowboy/audit/semantic/runner"
import { finding } from "./fixtures"

const FIXTURES = join(import.meta.dir, "workflow/fixtures")
const DEFECT_FILE = "packages/app/src/load.py"
const roots: string[] = []

afterEach(() => {
  process.exitCode = 0
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(name: "repo-defect" | "repo-clean"): string {
  const root = mkdtempSync(join(tmpdir(), `nocowboy-audit-confidence-${name}-`))
  roots.push(root)
  cpSync(join(FIXTURES, name), root, { recursive: true })
  return root
}

function emptyBaseline(root: string): string {
  const path = join(root, "baseline.json")
  writeBaseline(path, [])
  return path
}

function sink() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) } }
}

const HYPOTHESIS_CLAIM = {
  claim: "load silently accepts malformed JSON",
  file: DEFECT_FILE,
  line: 5,
  evidence: ["the try/catch is missing around the parse call"],
  repro: "bun test load",
  confidence: "hypothesis",
  requirementId: "req.profile.module.root",
}

describe("confidence policy", () => {
  test("only confirmed findings gate; hypothesis is a separate bucket", () => {
    const confirmed = finding({ confidence: "confirmed", symbol: "confirmed" })
    const hypothesis = finding({ confidence: "hypothesis", symbol: "hypothesis" })

    expect(isGatingFinding(confirmed)).toBe(true)
    expect(isGatingFinding(hypothesis)).toBe(false)
    expect(gatingFindings([confirmed, hypothesis]).map((item) => item.id)).toEqual([confirmed.id])
    expect(splitByConfidence([confirmed, hypothesis])).toEqual({
      confirmed: [confirmed],
      hypothesis: [hypothesis],
    })
  })

  test("a hypothesis never blocks at any severity", () => {
    const critical = finding({ confidence: "hypothesis", severity: "critical" })
    const ratchet = evaluateRatchet([critical], { version: 1, findings: [] })
    expect(ratchet.blockers).toEqual([])
    expect(ratchet.belowThreshold).toEqual([])
    expect(ratchet.hypothesis.map((item) => item.id)).toEqual([critical.id])
    expect(ratchet.exitCode).toBe(0)
    expect(ratchet.ok).toBe(true)
  })

  test("a confirmed finding blocks at or above the threshold", () => {
    const confirmed = finding({ confidence: "confirmed", severity: "error" })
    const ratchet = evaluateRatchet([confirmed], { version: 1, findings: [] })
    expect(ratchet.blockers.map((item) => item.id)).toEqual([confirmed.id])
    expect(ratchet.hypothesis).toEqual([])
    expect(ratchet.exitCode).toBe(1)
    expect(ratchet.ok).toBe(false)
  })

  test("the three report sections are explicit and a rejected claim is nowhere", () => {
    const confirmed = finding({ confidence: "confirmed", symbol: "proven", message: "proven defect" })
    const hypothesis = finding({ confidence: "hypothesis", symbol: "guess", message: "possible defect" })
    const sections = confidenceSections([confirmed, hypothesis], [
      { subsystem: "rust", language: "rust", reason: "no registered rule" },
    ])
    const text = renderConfidenceSections(sections)
    expect(text).toContain("confirmed (1):")
    expect(text).toContain("hypothesis (1):")
    expect(text).toContain("unchecked (1):")
    expect(text).toContain("proven defect")
    expect(text).toContain("possible defect")
    expect(text).toContain("rust (rust): no registered rule")
    expect(text).not.toContain("rejected")
  })
})

describe("promote confidences", () => {
  test("only confirmed findings create tickets; a hypothesis set creates none", () => {
    const root = fixture("repo-clean")
    const confirmed = finding({ confidence: "confirmed", symbol: "confirmed" })
    const hypothesis = finding({ confidence: "hypothesis", symbol: "hypothesis" })

    const mixed = promoteConfirmedFindings({ root, findings: [hypothesis, confirmed], version: "1.23.0" })
    expect(mixed.confirmed).toBe(1)
    expect(mixed.hypothesis).toBe(1)
    expect(mixed.created).toHaveLength(1)
    expect(mixed.created[0]!.id).toBe(confirmed.id)

    const root2 = fixture("repo-clean")
    const onlyGuesses = promoteConfirmedFindings({ root: root2, findings: [hypothesis], version: "1.23.0" })
    expect(onlyGuesses.confirmed).toBe(0)
    expect(onlyGuesses.created).toEqual([])
    const roadmap = JSON.parse(readFileSync(join(root2, "docs/roadmap.json"), "utf-8")) as { features: unknown[] }
    expect(roadmap.features).toEqual([])
  })

  test("promote refuses a finding set without confirmed findings", async () => {
    const root = fixture("repo-clean")
    const file = join(root, "findings.json")
    writeFileSync(file, JSON.stringify([finding({ confidence: "hypothesis", path: "a.py", symbol: "guess" })]))
    const out = sink()
    const code = await runPromote({ root, input: file }, out.io)
    expect(code).toBe(1)
    expect(out.err.join("")).toContain("confirmed findings")
    const roadmap = JSON.parse(readFileSync(join(root, "docs/roadmap.json"), "utf-8")) as { features: unknown[] }
    expect(roadmap.features).toEqual([])
  })
})

describe("end-to-end confidence gate", () => {
  test("AC1: a hypothesis-only run exits 0 and never creates a ticket", async () => {
    const root = fixture("repo-clean")
    const baseline = emptyBaseline(root)
    const agent: SemanticAgent = {
      async analyze() {
        return [HYPOTHESIS_CLAIM]
      },
    }
    const result = await runAuditWorkflow({
      root,
      mode: "full",
      language: "python",
      baselinePath: baseline,
      seenPath: null,
      semantic: { agent },
    })

    expect(result.exitCode).toBe(0)
    expect(result.ratchet.ok).toBe(true)
    expect(result.sections.confirmed).toEqual([])
    expect(result.sections.hypothesis).toHaveLength(1)
    expect(result.findings.every((item) => item.confidence === "hypothesis")).toBe(true)

    const promoted = promoteConfirmedFindings({ root, findings: result.findings, version: "1.23.0" })
    expect(promoted.created).toEqual([])

    const file = join(root, "findings.json")
    writeFileSync(file, JSON.stringify(result.findings))
    const refused = sink()
    expect(await runPromote({ root, input: file }, refused.io)).toBe(1)
    const roadmap = JSON.parse(readFileSync(join(root, "docs/roadmap.json"), "utf-8")) as { features: unknown[] }
    expect(roadmap.features).toEqual([])
  })

  test("AC2 + AC3 + AC5: a mixed set blocks and tickets only the confirmed finding", async () => {
    const root = fixture("repo-defect")
    const baseline = emptyBaseline(root)
    const agent: SemanticAgent = {
      async analyze() {
        return [
          { ...HYPOTHESIS_CLAIM, line: 2, claim: "eval trusts the caller's input" },
          { claim: "rejected claim", file: DEFECT_FILE, line: 2, evidence: [], repro: "", confidence: "hypothesis" },
        ]
      },
    }
    const result = await runAuditWorkflow({
      root,
      mode: "full",
      language: "python",
      baselinePath: baseline,
      seenPath: null,
      semantic: { agent },
    })

    // The deterministic Python defect is confirmed and blocks.
    expect(result.exitCode).toBe(1)
    expect(result.sections.confirmed).toHaveLength(1)
    expect(result.sections.confirmed[0]!.ruleId).toBe("language/python/py-dynamic-eval")
    // The semantic claim stays a hypothesis; the malformed claim is rejected.
    expect(result.sections.hypothesis).toHaveLength(1)
    // Every routed cell judges the same malformed claim, so it is rejected once
    // per cell; none of them may become a finding.
    expect(result.semantic?.rejected.length).toBeGreaterThanOrEqual(1)
    expect(result.semantic?.rejected.every((entry) => entry.problems.some((problem) => problem.includes("evidence")))).toBe(true)
    expect(result.findings.some((item) => item.message === "rejected claim")).toBe(false)
    expect(result.sections.unchecked.some((zone) => zone.language === "java")).toBe(true)

    const text = renderWorkflowText(result)
    expect(text).toContain("confirmed (1):")
    expect(text).toContain("hypothesis (1):")
    expect(text).toContain("unchecked (1):")
    expect(text).not.toContain("rejected claim")

    const promoted = promoteConfirmedFindings({ root, findings: result.findings, version: "1.23.0" })
    expect(promoted.created).toHaveLength(1)
    expect(promoted.created[0]!.id).toBe(result.sections.confirmed[0]!.id)
    expect(promoted.hypothesis).toBe(1)
  })

  test("the report command renders confirmed, hypothesis and unchecked sections", async () => {
    const root = fixture("repo-clean")
    const file = join(root, "findings.json")
    writeFileSync(
      file,
      JSON.stringify([
        finding({ confidence: "confirmed", symbol: "proven", message: "proven defect" }),
        finding({ confidence: "hypothesis", symbol: "guess", message: "possible defect" }),
      ]),
    )
    const out = sink()
    expect(await runReport({ input: file }, out.io)).toBe(0)
    const text = out.out.join("\n")
    expect(text).toContain("confirmed (1):")
    expect(text).toContain("hypothesis (1):")
    expect(text).toContain("unchecked (0):")
    expect(text).toContain("proven defect")
    expect(text).toContain("possible defect")
    // The fixture tree is untouched: a report never promotes.
    expect(existsSync(join(root, "docs", "backlog"))).toBe(false)
  })
})
