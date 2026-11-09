import { describe, expect, test } from "bun:test"
import type { AuditFinding } from "../../../../src/nocowboy/audit/finding"
import type { ContextBundle } from "../../../../src/nocowboy/audit/context/types"
import type { LanguagePack } from "../../../../src/nocowboy/audit/languages/types"
import type { Requirement } from "../../../../src/nocowboy/audit/requirements"
import { buildRequirementsContext, requirementsForZone } from "../../../../src/nocowboy/audit/requirements"
import { runSemanticAudit, type SemanticSubsystemInput } from "../../../../src/nocowboy/audit/semantic/pipeline"
import { createMemorySemanticCache } from "../../../../src/nocowboy/audit/semantic/cache"
import type { SemanticAgent, SemanticAgentRequest } from "../../../../src/nocowboy/audit/semantic/runner"

const pack: LanguagePack = {
  language: "typescript",
  title: "TypeScript",
  detection: { extensions: ["ts"], manifests: ["package.json"] },
  parser: { parse: true, definitions: true, calls: true, confidence: "exact" },
  rules: [],
  security: [],
  idioms: [],
  testConventions: [],
  source: "test",
  version: "1.0.0",
}

function context(hash: string): ContextBundle {
  return {
    subsystem: "core",
    language: "typescript",
    zoneFiles: ["src/a.ts"],
    snippets: [],
    callChains: [],
    definitions: [],
    diffs: [],
    unreadable: [],
    tests: [],
    docs: [],
    config: [],
    boundaries: [],
    fileBoundaries: [],
    budget: { maxBytes: 1, usedBytes: 0, truncated: false, dropped: [] },
    hash,
  }
}

function requirement(id: string, text = "Code must reject an empty id."): Requirement {
  return {
    id,
    source: "agents",
    title: text,
    text,
    refs: [{ path: "AGENTS.md" }],
    subsystems: ["core"],
    files: ["src/a.ts"],
  }
}

function claim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    claim: "check returns true for an empty id",
    file: "src/a.ts",
    line: 4,
    evidence: ["the guard compares length < 1"],
    repro: "bun test src/a.test.ts",
    confidence: "hypothesis",
    requirementId: "req.agents.security.1",
    ...overrides,
  }
}

function subsystem(overrides: Partial<SemanticSubsystemInput> = {}): SemanticSubsystemInput {
  return {
    name: "core",
    language: "typescript",
    files: ["src/a.ts"],
    pack,
    context: context("ctx-1"),
    requirements: [requirement("req.agents.security.1")],
    ...overrides,
  }
}

function recordingAgent(output: unknown[]) {
  const requests: SemanticAgentRequest[] = []
  const agent: SemanticAgent = {
    async analyze(request) {
      requests.push(request)
      return output
    },
  }
  return { agent, requests }
}

describe("agent finding contract", () => {
  test("drops a claim without the requirementId the zone declared", async () => {
    const { agent, requests } = recordingAgent([claim({ requirementId: undefined })])
    const report = await runSemanticAudit({ subsystems: [subsystem()], agent })
    expect(requests).toHaveLength(1)
    expect(report.findings).toHaveLength(0)
    expect(report.rejected).toHaveLength(1)
    expect(report.rejected[0]!.problems.join(" ")).toContain("requirementId")
    expect(report.coverage.checked).toEqual(["core"])
  })

  test("accepts a claim that cites the mapped requirement and carries it on the finding", async () => {
    const { agent } = recordingAgent([claim()])
    const report = await runSemanticAudit({ subsystems: [subsystem()], agent })
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]!.requirementId).toBe("req.agents.security.1")
    expect(report.findings[0]!.confidence).toBe("hypothesis")
  })

  test("rejects a requirement id that is not mapped to the zone", async () => {
    const { agent } = recordingAgent([claim({ requirementId: "req.agents.other.9" })])
    const report = await runSemanticAudit({ subsystems: [subsystem()], agent })
    expect(report.findings).toHaveLength(0)
    expect(report.rejected[0]!.problems.join(" ")).toContain("not mapped")
  })

  test("a zone with explicitly empty requirements is unchecked, never clean", async () => {
    const { agent, requests } = recordingAgent([])
    const report = await runSemanticAudit({ subsystems: [subsystem({ requirements: [] })], agent })
    expect(requests).toHaveLength(0)
    expect(report.coverage.unchecked).toEqual(["core"])
    expect(report.coverage.entries[0]!.reason).toBe("no-mapped-requirement")
  })

  test("the domain prompt and the mapped requirements reach the agent", async () => {
    const { agent, requests } = recordingAgent([])
    await runSemanticAudit({ subsystems: [subsystem({ domain: "security" })], agent })
    expect(requests[0]!.prompt).toContain("## Domain focus (security")
    expect(requests[0]!.prompt).toContain("req.agents.security.1")
  })
})

describe("semantic cache", () => {
  test("an unchanged zone spends no second call and is reported as a cache hit", async () => {
    const cache = createMemorySemanticCache()
    const first = recordingAgent([claim()])
    const firstReport = await runSemanticAudit({ subsystems: [subsystem()], agent: first.agent, cache })
    expect(first.requests).toHaveLength(1)
    expect(firstReport.cacheHits).toBe(0)

    const second = recordingAgent([claim()])
    const secondReport = await runSemanticAudit({ subsystems: [subsystem()], agent: second.agent, cache })
    expect(second.requests).toHaveLength(0)
    expect(secondReport.cacheHits).toBe(1)
    expect(secondReport.findings.map((finding: AuditFinding) => finding.id)).toEqual(
      firstReport.findings.map((finding) => finding.id),
    )
  })

  test("a changed requirement text invalidates the cached answer", async () => {
    const cache = createMemorySemanticCache()
    const first = recordingAgent([claim()])
    await runSemanticAudit({ subsystems: [subsystem()], agent: first.agent, cache })
    const changed = recordingAgent([claim()])
    await runSemanticAudit({
      subsystems: [subsystem({ requirements: [requirement("req.agents.security.1", "Code must reject a missing id.")] })],
      agent: changed.agent,
      cache,
    })
    expect(changed.requests).toHaveLength(1)
  })
})

describe("requirements context integration", () => {
  test("a mapped requirement is selected for its zone and cites files", () => {
    const context = buildRequirementsContext({
      root: "/tmp/does-not-matter",
      modules: [{ name: "core", root: "" }],
      paths: ["src/a.ts"],
      read: (path) => (path === "AGENTS.md" ? "## Security\n\n- `src/a.ts` must reject an empty id.\n" : undefined),
    })
    const selected = requirementsForZone(context, ["src/a.ts"], [{ name: "core", root: "" }])
    const agentRequirement = selected.find((entry) => entry.source === "agents")
    expect(agentRequirement?.files).toEqual(["src/a.ts"])
    expect(context.coverage.mapped).toBe(context.coverage.total)
  })
})
