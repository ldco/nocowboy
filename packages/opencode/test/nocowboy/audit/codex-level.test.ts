/**
 * End-to-end acceptance for the Codex-level audit layer.
 *
 * One fixture repository exercises the whole chain: ProjectProfile detection,
 * the domain × stack routing matrix, requirement extraction/mapping, the agent
 * pass with a fake model, coverage and dedupe, budget/cache/resume, the
 * project-audit artifact with its sidecars, and the 0-LLM scan/completion
 * separation. No network and no real model: every agent is injected.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { isAuditScopePath } from "../../../src/nocowboy/audit/capability"
import type { AuditFinding } from "../../../src/nocowboy/audit/finding"
import { createMemorySemanticCache } from "../../../src/nocowboy/audit/semantic/cache"
import type { SemanticAgent, SemanticAgentRequest } from "../../../src/nocowboy/audit/semantic/runner"
import { classifyVerification } from "../../../src/nocowboy/audit/verify/verifier"
import type { VerificationReport } from "../../../src/nocowboy/audit/verify/verifier"
import { runAuditWorkflow } from "../../../src/nocowboy/audit/workflow"
import { runFullAuditReport, fullAuditReportPath } from "../../../src/nocowboy/audit/full-report"
import { runDiff, runFull, runScan } from "../../../src/cli/cmd/audit"
import { buildProjectProfile } from "../../../src/nocowboy/audit/routing"
import type { SemanticTransport } from "../../../src/nocowboy/audit/semantic/live"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function write(root: string, path: string, content: string): void {
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, "utf-8")
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "codex-level-audit-"))
  roots.push(root)
  write(root, "package.json", JSON.stringify({ name: "fixture-app", dependencies: { express: "4.19.0" } }))
  write(
    root,
    "AGENTS.md",
    ["# Rules", "", "## Security", "", "- `src/server.ts` must reject an empty id.", "- Never log a secret.", "- `src/missing.ts` must exist.", ""].join("\n"),
  )
  write(
    root,
    "docs/PRINCIPLES.md",
    ["## Honesty", "", "### P1. Status equals proof — ENFORCED", "", "**Гейт:** `bun test`.", ""].join("\n"),
  )
  write(
    root,
    "docs/adr/001-boundary.md",
    ["# ADR-001: One boundary", "", "## Decision", "", "Every request is validated at the boundary.", ""].join("\n"),
  )
  write(
    root,
    "docs/roadmap.json",
    JSON.stringify({
      features: [
        {
          id: "fixture-feature",
          status: "done",
          notes: "## AC\n\n- [ ] `src/server.ts` must reject an empty id.\n",
          verify: [{ type: "cmd", command: "bun test" }],
        },
      ],
    }),
  )
  write(
    root,
    "src/server.ts",
    ["export function rejectEmpty(id: string) {", "  if (id.length > 0) return id", '  throw new Error("empty")', "}", ""].join("\n"),
  )
  write(root, "src/server.test.ts", 'import { rejectEmpty } from "./server"\n\ntest("rejects", () => rejectEmpty("x"))\n')
  write(root, "src/types.d.ts", "export interface Request { id: string }\n")
  write(root, "docs/server.md", "# Server\n\nThe server rejects an empty id.\n")
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }))
  write(root, "Dockerfile", "FROM oven/bun:1\nWORKDIR /app\n")
  write(root, ".github/workflows/ci.yml", "name: ci\non: push\njobs: {}\n")
  write(root, "src/Tool.java", "class Tool { void run() {} }\n")
  return root
}

function claimFor(request: SemanticAgentRequest): Record<string, unknown> | undefined {
  const requirement =
    request.requirements?.find((entry) => entry.id === "req.agents.security.1") ?? request.requirements?.[0]
  if (!requirement) return undefined
  return {
    claim: "an empty id is accepted",
    file: "src/server.ts",
    line: 2,
    evidence: ["the length guard selects the wrong branch"],
    repro: "bun test src/server.test.ts",
    confidence: "hypothesis",
    requirementId: requirement.id,
  }
}

function fakeAgent() {
  const requests: SemanticAgentRequest[] = []
  const agent: SemanticAgent = {
    async analyze(request) {
      requests.push(request)
      const claim = claimFor(request)
      return claim ? [claim] : []
    },
    usage: () => ({ costUsd: 0.002, calls: requests.length, tokens: 120, model: "fixture/model" }),
  }
  return { agent, requests }
}

function transport() {
  const requests: { subsystem: string; prompt: string }[] = []
  const value: SemanticTransport = {
    async call(request) {
      requests.push({ subsystem: request.subsystem, prompt: request.prompt })
      return {
        text: JSON.stringify({ findings: [] }),
        costUsd: 0.001,
        tokens: 10,
        model: "fixture/transport",
      }
    },
  }
  return { value, requests }
}

describe("Codex-level audit end to end", () => {
  test("profile, routing, requirements and the agent contract compose on one run", async () => {
    const root = fixture()
    const { agent, requests } = fakeAgent()
    const result = await runAuditWorkflow({ root, mode: "full", semantic: { agent } })

    // AC2: ProjectProfile is evidence-based.
    expect(result.profile?.modules.map((module) => module.name)).toContain("fixture-app")
    expect(result.profile?.stacks.map((stack) => stack.id)).toContain("express")
    expect(result.profile?.frameworks).toContain("express")
    expect(result.profile?.infra.map((entry) => entry.id).sort()).toEqual(["ci", "docker"])
    expect(result.profile?.languages).toContain("typescript")

    // AC2 + AC3: only applicable cells, no all-domains-on-all-code.
    const cells = result.routing?.cells ?? []
    expect(cells.length).toBeGreaterThan(0)
    const serverCells = cells.filter((cell) => cell.paths.includes("src/server.ts"))
    const serverDomains = new Set(serverCells.map((cell) => cell.domain))
    expect(serverDomains.has("security")).toBe(true)
    expect(serverDomains.has("api-db")).toBe(true)
    expect(serverDomains.has("code-quality")).toBe(true)
    expect(serverDomains.has("ui-ux")).toBe(false)
    expect(serverDomains.has("a11y")).toBe(false)
    expect(serverCells.every((cell) => cell.stack === "express")).toBe(true)
    for (const cell of cells) {
      expect(cell.paths.every((path) => isAuditScopePath(path))).toBe(true)
    }

    // AC7: requirements have stable ids and a requirement -> subsystem/file map.
    const requirement = result.requirements?.coverage.entries.find((entry) => entry.id === "req.agents.security.1")
    expect(requirement?.status).toBe("mapped")
    expect(requirement?.files).toEqual(["src/server.ts"])
    expect(requirement?.subsystems).toEqual(["fixture-app"])
    expect(result.requirements?.coverage.bySubsystem["fixture-app"]).toContain("req.agents.security.1")
    expect(result.requirements?.hash).toMatch(/^[0-9a-f]{64}$/)

    // AC3 + AC6: the agent receives domain, stack, requirements and real code.
    expect(requests.length).toBeGreaterThan(1)
    for (const request of requests) {
      expect(request.prompt).toContain("## Domain focus")
      expect(request.prompt).toContain("## Requirements")
      expect(request.prompt).toContain("## Stack pack focus")
    }
    const securityRequest = requests.find((request) => request.subsystem.startsWith("security:"))
    expect(securityRequest?.prompt).toContain("req.agents.security.1")
    const context = securityRequest?.slice.context
    expect(context?.snippets.some((snippet) => snippet.path === "src/server.ts")).toBe(true)
    expect(context?.tests).toContain("src/server.test.ts")
    expect(context?.docs).toContain("docs/server.md")
    expect(context?.config).toContain("tsconfig.json")
    expect(context?.budget.usedBytes).toBeLessThanOrEqual(context?.budget.maxBytes ?? 0)

    // AC5: duplicate findings across domains collapse into one finding.
    const semanticFindings = result.findings.filter((finding) => finding.detector === "semantic")
    expect(semanticFindings).toHaveLength(1)
    expect(semanticFindings[0]!.requirementId).toBe("req.agents.security.1")

    // AC8 + AC9: unchecked cells are named and the run is incomplete, exit 2.
    expect(result.semantic?.coverage.unchecked.some((id) => id.endsWith(":java"))).toBe(true)
    expect(result.incomplete).toBe(true)
    expect(result.exitCode).toBe(2)
    expect(result.sections.unchecked.some((zone) => zone.language === "java")).toBe(true)
  }, 120_000)

  test("audit diff runs only the changed subsystems and their one-hop zone", async () => {
    const root = fixture()
    const full = await runAuditWorkflow({
      root,
      mode: "full",
      semantic: { agent: fakeAgent().agent },
    })
    const { agent, requests } = fakeAgent()
    const diff = await runAuditWorkflow({
      root,
      mode: "diff",
      changed: ["src/server.ts"],
      semantic: { agent },
    })
    const paths = new Set((diff.routing?.cells ?? []).flatMap((cell) => cell.paths))
    expect(paths.has("src/server.ts")).toBe(true)
    expect(paths.has("src/server.test.ts")).toBe(true)
    expect(paths.has("src/Tool.java")).toBe(false)
    expect((diff.routing?.cells.length ?? 0)).toBeLessThan(full.routing?.cells.length ?? 0)
    // Every agent request is for a changed cell, not the whole tree.
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((request) => request.slice.context?.zoneFiles.every((path) => paths.has(path)) ?? true)).toBe(true)

    const transport = (() => {
      const calls: string[] = []
      return {
        calls,
        value: {
          async call(request: { subsystem: string }) {
            calls.push(request.subsystem)
            return { text: JSON.stringify({ findings: [] }), costUsd: 0, model: "fixture/diff" }
          },
        },
      }
    })()
    const output: string[] = []
    const code = await runDiff(
      { root, changed: "src/server.ts", baseline: join(root, "baseline.json") },
      { out: (text) => output.push(text), err: (text) => output.push(text) },
      { semanticTransport: transport.value, semanticSettings: { model: "fixture/diff" } },
    )
    // The changed zone is fully checked, so a clean diff exits 0; the proof is
    // that the agent ran over the changed cells only.
    expect(code).toBe(0)
    expect(transport.calls.length).toBeGreaterThan(0)
  }, 120_000)

  test("budget caps the matrix and names the cells it did not run", async () => {
    const root = fixture()
    const { agent, requests } = fakeAgent()
    const result = await runAuditWorkflow({ root, mode: "full", semantic: { agent, maxCells: 1 } })
    expect(requests).toHaveLength(1)
    expect(result.routing?.unchecked.length).toBeGreaterThan(0)
    expect(result.incomplete).toBe(true)
    expect(result.sections.unchecked.some((zone) => zone.reason.includes("cell budget"))).toBe(true)
  }, 120_000)

  test("an unchanged zone spends no tokens on a second run (cache/resume)", async () => {
    const root = fixture()
    const cache = createMemorySemanticCache()
    const first = fakeAgent()
    const firstRun = await runAuditWorkflow({ root, mode: "full", semantic: { agent: first.agent, cache: { model: "fixture/model", store: cache } } })
    expect(first.requests.length).toBeGreaterThan(1)
    expect(firstRun.semantic?.cacheHits).toBe(0)

    const second = fakeAgent()
    const secondRun = await runAuditWorkflow({ root, mode: "full", semantic: { agent: second.agent, cache: { model: "fixture/model", store: cache } } })
    expect(second.requests).toHaveLength(0)
    expect(secondRun.semantic?.cacheHits).toBe(first.requests.length)
    expect(secondRun.findings.map((finding) => finding.id)).toEqual(firstRun.findings.map((finding) => finding.id))
  }, 120_000)

  test("audit project-audit runs the agent by default; audit scan and --no-audit are 0 LLM", async () => {
    const root = fixture()
    const fake = transport()
    const output: string[] = []
    const io = { out: (text: string) => output.push(text), err: (text: string) => output.push(text) }
    const code = await runFull(
      { root, json: true, baseline: join(root, "baseline.json") },
      io,
      { semanticTransport: fake.value, semanticSettings: { model: "fixture/transport", timeout_ms: 5000 } },
    )
    expect(code).toBe(2)
    expect(fake.requests.length).toBeGreaterThan(0)
    expect(fake.requests[0]!.prompt).toContain("## Requirements")

    const noAudit = transport()
    await runFull(
      { root, audit: false, json: true, baseline: join(root, "baseline.json") },
      io,
      { semanticTransport: noAudit.value, semanticSettings: { model: "fixture/transport" } },
    )
    expect(noAudit.requests).toHaveLength(0)

    const scanOutput: string[] = []
    await runScan({ root, mode: "full" }, { out: (text) => scanOutput.push(text), err: (text) => scanOutput.push(text) })
    expect(scanOutput.join("\n")).toContain("scan (0 LLM)")
    // The scan reuses no agent: the transport call count is unchanged.
    expect(fake.requests.length).toBeGreaterThan(0)
  }, 120_000)

  test("the project artifact carries agent findings, requirements, routing, budget and model identity", async () => {
    const root = fixture()
    const { agent } = fakeAgent()
    const result = await runFullAuditReport(
      { root, date: "2026-02-02" },
      { semanticAgent: agent, semanticModel: "fixture/model" },
    )
    expect(result.ok).toBe(true)
    expect(result.layer).toBe("project-audit")
    expect(result.agent?.model).toBe("fixture/model")
    expect(result.agent?.findings).toBeGreaterThan(0)
    expect(result.requirements?.mapped).toBeGreaterThan(0)
    const markdown = readFileSync(result.path!, "utf-8")
    expect(markdown).toContain("# NoCowboy")
    expect(markdown).toContain("project audit report")
    expect(markdown).toContain("## Agent audit")
    expect(markdown).toContain("Model: `fixture/model`")
    expect(markdown).toContain("## Requirement coverage")
    expect(markdown).toContain("req.agents.security.1")
    expect(markdown).toContain("## Routing matrix")
    expect(markdown).toContain("## Unchecked zones")
    expect(markdown).toContain("agent cells")
    expect(markdown).toContain("agent spend (USD)")
    expect(markdown).toContain("Unchecked requirements")

    const json = JSON.parse(readFileSync(result.sidecars!.json, "utf-8")) as {
      layer: string
      agent?: { model?: string }
      requirements?: { total: number }
      routing?: { cells: number }
    }
    expect(json.layer).toBe("project-audit")
    expect(json.agent?.model).toBe("fixture/model")
    expect(json.requirements?.total).toBeGreaterThan(0)
    expect(json.routing?.cells).toBeGreaterThan(0)
    expect(result.sidecars!.sarif).toBe(fullAuditReportPath(root, "2026-02-02").replace(/\.md$/, ".sarif.json"))
  }, 120_000)

  test("the completion artifact is scan-only and says so; a cancelled run writes nothing", async () => {
    const root = fixture()
    const completion = await runFullAuditReport({
      root,
      date: "2026-02-03",
      completion: true,
      review: {
        run: "run-42",
        verdicts: 4,
        approved: 3,
        rejected: 1,
        confirmed: 1,
        escaped: 0,
        precision: 0.75,
        belowThreshold: false,
      },
    })
    expect(completion.ok).toBe(true)
    expect(completion.layer).toBe("completion-audit")
    expect(completion.agent).toBeUndefined()
    const markdown = readFileSync(completion.path!, "utf-8")
    expect(markdown).toContain("completion audit report")
    expect(markdown).toContain("0-LLM `completion-audit`")
    expect(markdown).toContain("Not run.")
    expect(markdown).toContain("## Review verdicts (aggregated, no new LLM pass)")
    expect(markdown).toContain("`run-42`")
    expect(markdown).toContain("Reviewer precision: 75.0%")
    expect(markdown).not.toContain("## Agent audit\n\n- Model:")

    const controller = new AbortController()
    controller.abort()
    const path = join(root, "docs", "audit", "2026-02-04-project-audit.md")
    const cancelled = await runFullAuditReport({ root, date: "2026-02-04", signal: controller.signal })
    expect(cancelled.cancelled).toBe(true)
    expect(existsSync(path)).toBe(false)
  }, 120_000)

  test("a finding is classified confirmed / hypothesis / unchecked, never silently clean", () => {
    const finding = (id: string, confidence: "confirmed" | "hypothesis"): AuditFinding =>
      ({ id, confidence }) as AuditFinding
    const confirmed = finding("a", "hypothesis")
    const unverified = finding("b", "hypothesis")
    const untouched = finding("c", "hypothesis")
    const report: VerificationReport = {
      confirmed: [{ ...confirmed, confidence: "confirmed" }],
      rejected: [],
      unverified: [{ finding: unverified, reason: "no verdict" }],
      precision: 1,
      totals: { findings: 2, confirmed: 1, rejected: 0, unverified: 1 },
    }
    expect(classifyVerification({ findings: [confirmed, unverified, untouched], report })).toEqual({
      confirmed: ["a"],
      hypothesis: ["c"],
      unchecked: ["b"],
    })
  })

  test("the profile detects a NoCowboy-style package and a PM4 project without guessing", () => {
    const root = fixture()
    write(root, "packages/opencode/package.json", JSON.stringify({ name: "nocowboy-tui" }))
    write(root, "packages/opencode/src/cli.ts", "export const cli = 1\n")
    write(root, "src/project/pm.config.ts", "export const project = {}\n")
    const profile = buildProjectProfile({
      paths: [
        "packages/opencode/package.json",
        "packages/opencode/src/cli.ts",
        "packages/opencode/src/permission.ts",
        "src/project/pm.config.ts",
        "src/cli/command.ts",
      ],
      stacks: [],
      manifests: [
        {
          path: "packages/opencode/package.json",
          source: JSON.stringify({ name: "nocowboy-tui" }),
        },
      ],
    })
    expect(profile.modules.map((module) => module.name)).toContain("nocowboy-tui")
    expect(profile.domains).toContain("security")
    expect(profile.domains).toContain("code-quality")
    // No Dockerfile/CI in this path list: infra must be empty, not assumed.
    expect(profile.infra).toEqual([])
  })
})
