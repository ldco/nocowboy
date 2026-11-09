import { describe, expect, test } from "bun:test"
import { isAuditFinding } from "../../../../src/nocowboy/audit/finding"
import type { LanguagePack } from "../../../../src/nocowboy/audit/languages/types"
import {
  createLiveSemanticAgent,
  extractSemanticJson,
  resolveCompletionModel,
  resolveSemanticSettings,
  semanticSettingsFromConfig,
  SemanticBudgetError,
  SemanticSettingsError,
  SemanticTimeoutError,
  SemanticTokenBudgetError,
  type SemanticSettings,
  type SemanticTransportResult,
  type SemanticTransport,
  type SemanticTransportRequest,
} from "../../../../src/nocowboy/audit/semantic/live"
import { NoCowboyModelAuthority } from "../../../../src/nocowboy/config/model-authority"
import { runSemanticAudit } from "../../../../src/nocowboy/audit/semantic/pipeline"
import { runSemanticSubsystem, type SemanticAgentRequest } from "../../../../src/nocowboy/audit/semantic/runner"

const CLAIM = {
  claim: "run returns 0 instead of failing when check is inverted",
  file: "src/engine.ts",
  line: 7,
  evidence: ["call edge src/engine.ts#run -> src/engine.ts#check is exact"],
  repro: "bun test src/engine.test.ts",
  confidence: "hypothesis",
}

function pack(): LanguagePack {
  return {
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
}

function transport(
  responses: Array<string | Error | ((request: SemanticTransportRequest) => Promise<SemanticTransportResult>)>,
) {
  const requests: SemanticTransportRequest[] = []
  let index = 0
  const impl: SemanticTransport = {
    async call(request) {
      requests.push(request)
      const next = responses[Math.min(index, responses.length - 1)]
      index += 1
      if (next === undefined) throw new Error("transport ran out of responses")
      if (next instanceof Error) throw next
      if (typeof next === "function") return next(request)
      return { text: next, costUsd: 0 }
    },
  }
  return { transport: impl, requests, calls: () => index }
}

function agentRequest(subsystem = "src/core"): SemanticAgentRequest {
  return {
    subsystem,
    language: "typescript",
    prompt: "audit this slice",
    slice: {
      subsystem,
      language: "typescript",
      files: ["src/engine.ts"],
      symbols: [],
      callEdges: [],
      importEdges: [],
      findings: [],
      stats: { symbols: 0, callEdges: 0, importEdges: 0, findings: 0, truncated: false },
    },
  }
}

async function runSubsystem(transportImpl: SemanticTransport, settings: SemanticSettings = {}) {
  const agent = createLiveSemanticAgent({ settings, transport: transportImpl })
  return runSemanticSubsystem({
    subsystem: "src/core",
    language: "typescript",
    files: ["src/engine.ts"],
    pack: pack(),
    agent,
  })
}

describe("live semantic transport extraction", () => {
  test("parses a bare JSON array", () => {
    expect(extractSemanticJson(`[${JSON.stringify(CLAIM)}]`)).toEqual([CLAIM])
  })

  test("unwraps a fenced JSON block", () => {
    expect(extractSemanticJson('Here you go:\n```json\n{"findings": []}\n```')).toEqual({ findings: [] })
  })

  test("returns raw text when no JSON exists so the runner can mark it unchecked", () => {
    expect(extractSemanticJson("I could not find anything.")).toBe("I could not find anything.")
    expect(extractSemanticJson("   ")).toBe("")
  })
})

describe("live completion model selection", () => {
  test("an audit completion reads the model authority, never an unnamed provider default", () => {
    expect(
      NoCowboyModelAuthority.format(resolveCompletionModel("openrouter/qwen/qwen3.8-flash", undefined)),
    ).toBe("openrouter/qwen/qwen3.8-flash")
    expect(
      NoCowboyModelAuthority.format(
        resolveCompletionModel(undefined, { providerID: "deepseek", modelID: "deepseek-flash" }),
      ),
    ).toBe("deepseek/deepseek-flash")
    expect(resolveCompletionModel(undefined, undefined)).toEqual(NoCowboyModelAuthority.DEFAULT_MODEL)
    expect(resolveCompletionModel("not-a-model", undefined)).toEqual(NoCowboyModelAuthority.DEFAULT_MODEL)
  })
})

describe("live semantic settings", () => {
  test("reads and trims audit.semantic config", () => {
    expect(
      semanticSettingsFromConfig({
        audit: {
          semantic: {
            model: " test/model ",
            agent: " reviewer ",
            timeout_ms: 1000,
            retries: 2,
            max_cost_usd: 0.5,
            max_tokens: 20_000,
          },
        },
      }),
    ).toEqual({
      model: "test/model",
      agent: "reviewer",
      timeout_ms: 1000,
      retries: 2,
      max_cost_usd: 0.5,
      max_tokens: 20_000,
    })
  })

  test("defaults a missing section to undefined", () => {
    expect(semanticSettingsFromConfig({})).toBeUndefined()
    expect(semanticSettingsFromConfig({ audit: {} })).toBeUndefined()
  })

  test("defaults timeout and retries and rejects an unbounded or negative configuration", () => {
    const resolved = resolveSemanticSettings(undefined)
    expect(resolved.timeoutMs).toBe(180_000)
    expect(resolved.retries).toBe(1)
    expect(resolved.agent).toBe("reviewer")

    expect(() => resolveSemanticSettings({ timeout_ms: 0 })).toThrow(SemanticSettingsError)
    expect(() => resolveSemanticSettings({ retries: -1 })).toThrow(SemanticSettingsError)
    expect(() => resolveSemanticSettings({ max_cost_usd: -1 })).toThrow(SemanticSettingsError)
    expect(() => resolveSemanticSettings({ max_tokens: 0 })).toThrow(SemanticSettingsError)
  })
})

describe("live semantic agent", () => {
  test("a fake transport produces validated hypothesis findings", async () => {
    const fake = transport([`[${JSON.stringify(CLAIM)}]`])
    const result = await runSubsystem(fake.transport)
    expect(result.status).toBe("findings")
    expect(result.checked).toBe(true)
    expect(result.findings).toHaveLength(1)
    expect(isAuditFinding(result.findings[0])).toBe(true)
    expect(result.findings[0]?.detector).toBe("semantic")
    expect(result.findings[0]?.confidence).toBe("hypothesis")
    expect(fake.requests).toHaveLength(1)
  })

  test("an empty or malformed answer is unchecked, never clean", async () => {
    for (const body of ["", "no findings here", '{"result":"none"}']) {
      const result = await runSubsystem(transport([body]).transport)
      expect(result.status).toBe("unchecked")
      expect(result.checked).toBe(false)
      expect(result.reason).toContain("invalid-agent-output")
    }
  })

  test("a timeout yields unchecked with a bounded reason", async () => {
    const hanging = transport([() => new Promise<SemanticTransportResult>(() => {})])
    const result = await runSubsystem(hanging.transport, { timeout_ms: 20, retries: 0 })
    expect(result.status).toBe("unchecked")
    expect(result.reason).toContain("timed out")
    expect(result.checked).toBe(false)
  })

  test("the agent throws a typed timeout and a typed budget error", async () => {
    const hanging = createLiveSemanticAgent({
      settings: { timeout_ms: 10, retries: 0 },
      transport: transport([() => new Promise<SemanticTransportResult>(() => {})]).transport,
    })
    await expect(hanging.analyze(agentRequest())).rejects.toBeInstanceOf(SemanticTimeoutError)

    const spending = createLiveSemanticAgent({
      settings: { max_cost_usd: 0.001 },
      transport: transport([() => Promise.resolve({ text: "[]", costUsd: 0.002 })]).transport,
    })
    await spending.analyze(agentRequest())
    await expect(spending.analyze(agentRequest())).rejects.toBeInstanceOf(SemanticBudgetError)

    const tokenizing = createLiveSemanticAgent({
      settings: { max_tokens: 50 },
      transport: transport([() => Promise.resolve({ text: "[]", costUsd: 0, tokens: 80 })]).transport,
    })
    await tokenizing.analyze(agentRequest())
    expect(tokenizing.usage?.().tokens).toBe(80)
    await expect(tokenizing.analyze(agentRequest())).rejects.toBeInstanceOf(SemanticTokenBudgetError)
  })

  test("a transient transport failure is retried and can still produce findings", async () => {
    const fake = transport([new Error("provider unavailable"), `[${JSON.stringify(CLAIM)}]`])
    const agent = createLiveSemanticAgent({ settings: { retries: 1 }, transport: fake.transport })
    const result = await runSemanticSubsystem({
      subsystem: "src/core",
      language: "typescript",
      files: ["src/engine.ts"],
      pack: pack(),
      agent,
    })
    expect(result.status).toBe("findings")
    expect(fake.calls()).toBe(2)
    expect(agent.usage?.().calls).toBe(1)
  })

  test("a cost budget stops further calls and leaves the rest unchecked", async () => {
    const fake = transport([() => Promise.resolve({ text: "[]", costUsd: 0.002 })])
    const agent = createLiveSemanticAgent({ settings: { max_cost_usd: 0.001 }, transport: fake.transport })
    const report = await runSemanticAudit({
      subsystems: [
        { name: "first", language: "typescript", files: ["src/engine.ts"], pack: pack() },
        { name: "second", language: "typescript", files: ["src/engine.ts"], pack: pack() },
      ],
      agent,
    })
    expect(report.coverage.checked).toEqual(["first"])
    expect(report.coverage.unchecked).toEqual(["second"])
    expect(report.coverage.entries.find((entry) => entry.subsystem === "second")?.reason).toContain("budget")
  })
})

describe("semantic pipeline report", () => {
  test("records cost and elapsed time, and one failing subsystem does not crash the run", async () => {
    const fake = transport([
      () => Promise.resolve({ text: `[${JSON.stringify(CLAIM)}]`, costUsd: 0.002, tokens: 1234, model: "test/model" }),
      new Error("provider exploded"),
    ])
    const agent = createLiveSemanticAgent({ settings: {}, transport: fake.transport })
    const report = await runSemanticAudit({
      subsystems: [
        { name: "good", language: "typescript", files: ["src/engine.ts"], pack: pack() },
        { name: "broken", language: "typescript", files: ["src/engine.ts"], pack: pack() },
      ],
      agent,
    })

    expect(report.findings).toHaveLength(1)
    expect(report.coverage.checked).toEqual(["good"])
    expect(report.coverage.unchecked).toEqual(["broken"])
    expect(report.costUsd).toBeCloseTo(0.002)
    expect(report.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(report.usage?.model).toBe("test/model")
    expect(report.usage?.tokens).toBe(1234)
    expect(report.text).toContain("semantic run:")
    expect(report.text).toContain("$0.0020")
    expect(report.text).toContain("1234 token(s)")
  })
})
