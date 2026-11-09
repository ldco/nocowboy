import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import { AuditBudget, AuditBudgetExceeded } from "@/nocowboy/audit/policy/budget"
import { staticCapabilities, type ModelCapability } from "@/nocowboy/audit/policy/capability"
import { AUDIT_DOMAINS } from "@/nocowboy/audit/routing/domains"
import {
  AuditPolicyBlocked,
  createPolicySemanticAgent,
  formatPolicySummary,
  policyCacheIdentity,
  renderPolicySection,
  resolveAuditPolicy,
  type AuditModelRef,
  type AuditPolicy,
  type AuditPolicyConfig,
} from "@/nocowboy/audit/policy"
import type { SemanticAgent, SemanticAgentRequest } from "@/nocowboy/audit/semantic/runner"
import type { Requirement } from "@/nocowboy/audit/requirements"

/** The catalog the tests resolve against; a model absent here is unavailable. */
const CAPABILITIES: Record<string, ModelCapability> = {
  "deepseek/deepseek-flash": { image: true, version: "2026-01-17" },
  "deepseek/deepseek-v4-pro": { image: false, version: "2026-01-01" },
  "openrouter/qwen/qwen3.8-flash": { image: true, version: "2026-02-02" },
  "openrouter/deepseek/deepseek-flash": { image: true, version: "2026-01-17" },
  "moonshotai/kimi-k3": { image: true, version: "2026-03-03" },
}

const capabilities = staticCapabilities(CAPABILITIES)

function config(audit: NonNullable<AuditPolicyConfig["audit"]>, extra: Partial<AuditPolicyConfig> = {}): AuditPolicyConfig {
  return { audit, agent: { reviewer: { model: "deepseek/deepseek-flash" } }, ...extra }
}

function resolve(audit: NonNullable<AuditPolicyConfig["audit"]>, extra: Partial<AuditPolicyConfig> = {}): AuditPolicy {
  return resolveAuditPolicy({ effective: config(audit, extra), capabilities })
}

const requirement: Requirement = {
  id: "req.agents.no-silent-clean",
  source: "agents",
  title: "No silent clean",
  text: "An unchecked zone must never be reported clean.",
  refs: [{ path: "AGENTS.md", line: 1 }],
  subsystems: ["packages/opencode"],
  files: ["packages/opencode/src/audit.ts"],
}

function request(input: Partial<SemanticAgentRequest> = {}): SemanticAgentRequest {
  const subsystem = input.subsystem ?? "packages/opencode/src/audit.ts"
  const language = input.language ?? "typescript"
  return {
    subsystem,
    language,
    prompt: "review this subsystem",
    slice: {
      subsystem,
      language,
      files: ["packages/opencode/src/audit.ts"],
      symbols: [],
      callEdges: [],
      importEdges: [],
      findings: [],
      stats: { symbols: 0, callEdges: 0, importEdges: 0, findings: 0, truncated: false },
    },
    ...input,
  }
}

interface FakeCall {
  domain: string
  model: string
  prompt: string
}

/** A per-model fake that reports measurable usage, so the router can delta it. */
function fakeFactory(calls: FakeCall[]) {
  return {
    create({ domain, model }: { domain: string; model: AuditModelRef }): SemanticAgent {
      let callCount = 0
      let tokens = 0
      let cost = 0
      const label = `${model.provider}/${model.model}`
      return {
        async analyze(input: SemanticAgentRequest) {
          callCount += 1
          tokens += 120
          cost += 0.02
          calls.push({ domain, model: label, prompt: input.prompt })
          return []
        },
        usage() {
          return { calls: callCount, tokens, costUsd: cost, model: label }
        },
      }
    },
  }
}

describe("domain model selection", () => {
  test("audit.domains.<domain>.model is the detector and the default specialist", () => {
    const policy = resolve({ domains: { security: { model: "deepseek/deepseek-v4-pro" } } })
    const security = policy.domains.security
    expect(security).toBeDefined()
    if (!security) return
    expect(`${security.detector.provider}/${security.detector.model}`).toBe("deepseek/deepseek-v4-pro")
    expect(`${security.effective.provider}/${security.effective.model}`).toBe("deepseek/deepseek-v4-pro")
    expect(security.detector.source).toBe("config")
    expect(security.status).toBe("ok")
    expect(policy.problems).toEqual([])
  })

  test("a domain without an override reads the model authority, not a private default", () => {
    const policy = resolve({})
    const deps = policy.domains.deps
    expect(deps).toBeDefined()
    if (!deps) return
    expect(`${deps.effective.provider}/${deps.effective.model}`).toBe("deepseek/deepseek-flash")
    expect(deps.effective.source).toBe("global")
  })

  test("with nothing configured the detector is the authority default, reported as such", () => {
    const policy = resolveAuditPolicy({ effective: {}, capabilities })
    const security = policy.domains.security
    expect(security).toBeDefined()
    if (!security) return
    const builtin = NoCowboyModelAuthority.defaultFor("reviewer")
    expect(`${security.effective.provider}/${security.effective.model}`).toBe(
      `${builtin.providerID}/${builtin.modelID}`,
    )
    expect(security.effective.source).toBe("default")
  })

  test("two domains can run different detector models", () => {
    const policy = resolve({
      domains: {
        security: { model: "deepseek/deepseek-flash" },
        "api-db": { model: "moonshotai/kimi-k3" },
      },
    })
    expect(`${policy.domains.security?.effective.provider}/${policy.domains.security?.effective.model}`).toBe(
      "deepseek/deepseek-flash",
    )
    expect(`${policy.domains["api-db"]?.effective.provider}/${policy.domains["api-db"]?.effective.model}`).toBe(
      "moonshotai/kimi-k3",
    )
  })

  test("every known audit domain is resolved", () => {
    const policy = resolve({})
    for (const domain of AUDIT_DOMAINS) expect(policy.domains[domain]).toBeDefined()
    expect(policy.default.domain).toBe("default")
  })

  test("an unknown domain key refuses the policy instead of running silently", () => {
    const policy = resolve({ domains: { securoty: { model: "deepseek/deepseek-flash" } } })
    expect(policy.problems.join("\n")).toContain("audit.domains.securoty is not an audit domain")
  })
})

describe("vision domains", () => {
  test("a text-only model is refused for ui-ux: the domain is unchecked, never clean", () => {
    const policy = resolve({ domains: { "ui-ux": { model: "deepseek/deepseek-v4-pro" } } })
    const ui = policy.domains["ui-ux"]
    expect(ui).toBeDefined()
    if (!ui) return
    expect(ui.status).toBe("unchecked")
    expect(ui.reason ?? "").toContain("vision-required")
    expect(ui.reason ?? "").toContain("deepseek/deepseek-v4-pro")
  })

  test("deepseek-v4-pro is not assignable to the visual audit even as the scoped default", () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-v4-pro" } })
    expect(policy.domains["ui-ux"]?.status).toBe("unchecked")
    expect(policy.domains.design?.status).toBe("unchecked")
    expect(policy.domains.security?.status).toBe("ok")
  })

  test("a vision-capable specialist is accepted and its image capability is reported", () => {
    const policy = resolve({
      domains: {
        "ui-ux": { model: "deepseek/deepseek-flash", specialist_model: "openrouter/qwen/qwen3.8-flash" },
      },
    })
    const ui = policy.domains["ui-ux"]
    expect(ui).toBeDefined()
    if (!ui) return
    expect(ui.status).toBe("ok")
    expect(`${ui.effective.provider}/${ui.effective.model}`).toBe("openrouter/qwen/qwen3.8-flash")
    expect(ui.effective.image).toBe(true)
    expect(ui.detector.image).toBe(true)
  })
})

describe("independent verifier", () => {
  test("the verifier cannot be the detector model", () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-flash" }, verify: { model: "deepseek/deepseek-flash" } })
    expect(policy.verifier.status).toBe("unavailable")
    expect(policy.verifier.reason ?? "").toContain("matches the detector")
  })

  test("the verifier cannot share the detector vendor through an aggregator", () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      verify: { model: "openrouter/deepseek/deepseek-flash" },
    })
    expect(policy.verifier.status).toBe("unavailable")
    expect(policy.verifier.reason ?? "").toContain("vendor deepseek")
  })

  test("a different vendor is accepted", () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      verify: { model: "openrouter/qwen/qwen3.8-flash" },
    })
    expect(policy.verifier.status).toBe("ok")
    expect(policy.verifier.model?.vendor).toBe("qwen")
  })

  test("the independence rule covers a domain detector, not only the shared default", () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      domains: { security: { model: "moonshotai/kimi-k3" } },
      verify: { model: "moonshotai/kimi-k3" },
    })
    expect(policy.verifier.status).toBe("unavailable")
    expect(policy.verifier.reason ?? "").toContain("domain security")
  })

  test("an unavailable verifier model is reported with its reason", () => {
    const policy = resolve({ verify: { model: "vendor/missing" } })
    expect(policy.verifier.status).toBe("unavailable")
    expect(policy.verifier.reason ?? "").toContain("model-unavailable")
  })
})

describe("report model", () => {
  test("audit.report.model is used when configured", () => {
    const policy = resolve({ report: { model: "moonshotai/kimi-k3" } })
    expect(`${policy.report.provider}/${policy.report.model}`).toBe("moonshotai/kimi-k3")
  })

  test("the report model defaults to the detector", () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-v4-pro" } })
    expect(`${policy.report.provider}/${policy.report.model}`).toBe("deepseek/deepseek-v4-pro")
  })
})

describe("fallback and unavailability", () => {
  test("an unavailable model falls back only to an explicitly configured fallback_model", () => {
    const policy = resolve({
      domains: { security: { model: "vendor/retired", fallback_model: "deepseek/deepseek-flash" } },
    })
    const security = policy.domains.security
    expect(security).toBeDefined()
    if (!security) return
    expect(security.status).toBe("ok")
    expect(`${security.effective.provider}/${security.effective.model}`).toBe("deepseek/deepseek-flash")
    expect(security.fallback?.from).toBe("vendor/retired")
    expect(security.fallback?.to).toBe("deepseek/deepseek-flash")
    expect(security.fallback?.reason ?? "").toContain("model-unavailable")
  })

  test("without a fallback the domain is unchecked and names the reason", () => {
    const policy = resolve({ domains: { security: { model: "vendor/retired" } } })
    const security = policy.domains.security
    expect(security).toBeDefined()
    if (!security) return
    expect(security.status).toBe("unchecked")
    expect(security.reason ?? "").toContain("model-unavailable")
    expect(security.reason ?? "").toContain("fallback_model")
  })

  test("a fallback that cannot read images does not rescue a visual domain", () => {
    const policy = resolve({
      domains: {
        "ui-ux": { model: "vendor/retired", fallback_model: "deepseek/deepseek-v4-pro" },
      },
    })
    expect(policy.domains["ui-ux"]?.status).toBe("unchecked")
    expect(policy.domains["ui-ux"]?.reason ?? "").toContain("vision-required")
  })
})

describe("budget", () => {
  test("on_exceed downgrade without a downgrade model is a policy problem", () => {
    const policy = resolve({ budget: { on_exceed: "downgrade" } })
    expect(policy.problems.join("\n")).toContain("downgrade_model is not set")
  })

  test("a negative limit is refused, never clamped", () => {
    const policy = resolve({ budget: { run: { max_cost_usd: -1 } } })
    expect(policy.problems.join("\n")).toContain("audit.budget.run.max_cost_usd must be a non-negative number")
  })

  test("legacy semantic caps fold into the run budget", () => {
    const policy = resolve({ semantic: { max_cost_usd: 3, max_tokens: 1000 } })
    expect(policy.budget.run?.max_cost_usd).toBe(3)
    expect(policy.budget.run?.max_tokens).toBe(1000)
  })
})

describe("policy identity", () => {
  test("cache identity changes when a domain model changes", () => {
    const first = resolve({ domains: { security: { model: "deepseek/deepseek-flash" } } })
    const second = resolve({ domains: { security: { model: "deepseek/deepseek-v4-pro" } } })
    expect(policyCacheIdentity(first)).not.toBe(policyCacheIdentity(second))
    expect(policyCacheIdentity(first)).toBe(policyCacheIdentity(resolve({ domains: { security: { model: "deepseek/deepseek-flash" } } })))
  })

  test("cache identity changes when the prompt boundary changes", () => {
    const redacted = resolve({ semantic: { model: "deepseek/deepseek-flash" } })
    const raw = resolve({ semantic: { model: "deepseek/deepseek-flash" }, egress: { redact: false } })
    expect(policyCacheIdentity(redacted)).not.toBe(policyCacheIdentity(raw))
  })
})

describe("live router", () => {
  test("the domain selects the model that actually runs", async () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      domains: { "ui-ux": { model: "openrouter/qwen/qwen3.8-flash" } },
      verify: { model: "moonshotai/kimi-k3" },
    })
    const calls: FakeCall[] = []
    const agent = createPolicySemanticAgent({ policy, factory: fakeFactory(calls) })
    await agent.analyze(request({ domain: "ui-ux", subsystem: "packages/opencode/src/ui.ts" }))
    await agent.analyze(request({ domain: "security", subsystem: "packages/opencode/src/api.ts" }))
    expect(calls.map((call) => `${call.domain}:${call.model}`)).toEqual([
      "ui-ux:openrouter/qwen/qwen3.8-flash",
      "security:deepseek/deepseek-flash",
    ])
  })

  test("a refused domain throws and is recorded unchecked, never clean", async () => {
    const policy = resolve({
      domains: { security: { model: "vendor/retired" } },
    })
    const calls: FakeCall[] = []
    const agent = createPolicySemanticAgent({ policy, factory: fakeFactory(calls) })
    let error: unknown
    try {
      await agent.analyze(request({ domain: "security" }))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(AuditPolicyBlocked)
    expect(calls.length).toBe(0)
    const summary = agent.policy?.()
    expect(summary).toBeDefined()
    if (!summary) return
    expect(summary.unchecked.some((row) => row.domain === "security")).toBe(true)
  })

  test("budget exhaustion refuses the next call as unchecked", async () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      budget: { run: { max_calls: 1 }, on_exceed: "skip" },
    })
    const calls: FakeCall[] = []
    const budget = new AuditBudget(policy.budget, { now: () => 0 })
    const agent = createPolicySemanticAgent({ policy, budget, factory: fakeFactory(calls), now: () => 0 })
    await agent.analyze(request({ domain: "security" }))
    let error: unknown
    try {
      await agent.analyze(request({ domain: "security" }))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(AuditPolicyBlocked)
    if (!(error instanceof AuditPolicyBlocked)) return
    expect(error.message).toContain("budget exhausted")
    expect(calls.length).toBe(1)
    const summary = agent.policy?.()
    expect(summary?.unchecked.some((row) => row.domain === "security")).toBe(true)
  })

  test("the budget ledger refuses on its own, with a typed error", () => {
    const budget = new AuditBudget({ item: { max_calls: 0 } }, { now: () => 0 })
    expect(() => budget.before({ domain: "security", batch: "a" })).toThrow(AuditBudgetExceeded)
  })

  test("the report carries per-domain identity, hashes, tokens, cost and time", async () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      verify: { model: "openrouter/qwen/qwen3.8-flash" },
    })
    const calls: FakeCall[] = []
    let clock = 0
    const agent = createPolicySemanticAgent({
      policy,
      factory: fakeFactory(calls),
      now: () => (clock += 5),
    })
    await agent.analyze(request({ domain: "security", requirements: [requirement] }))
    const summary = agent.policy?.()
    expect(summary).toBeDefined()
    if (!summary) return
    const usage = summary.usage.find((row) => row.domain === "security")
    expect(usage).toBeDefined()
    if (!usage) return
    expect(usage.provider).toBe("deepseek")
    expect(usage.model).toBe("deepseek-flash")
    expect(usage.version).toBe("2026-01-17")
    expect(usage.calls).toBe(1)
    expect(usage.tokens).toBe(120)
    expect(usage.costUsd).toBeCloseTo(0.02)
    expect(usage.elapsedMs).toBe(5)
    expect(usage.promptHash).toMatch(/^[a-f0-9]{64}$/)
    expect(usage.sliceHash).toMatch(/^[a-f0-9]{64}$/)
    expect(usage.requirementHash).toMatch(/^[a-f0-9]{64}$/)
    expect(usage.status).toBe("ok")
    expect(summary.verifier?.vendor).toBe("qwen")
    expect(summary.verifier?.role).toBe("verifier")
    expect(summary).toBeDefined()
    const text = renderPolicySection(summary).join("\n")
    expect(text).toContain("deepseek/deepseek-flash")
    expect(text).toContain("image: yes")
    expect(text).toContain("Call limits")
    expect(text).toContain("Model policy")
    expect(text).toContain("1 domain(s) ran")
    expect(text).toContain("deepseek/deepseek-flash")
    expect(formatPolicySummary(summary)).toContain("1 domain(s) ran")
  })

  test("redaction runs before the prompt leaves the process", async () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-flash" } })
    const calls: FakeCall[] = []
    const agent = createPolicySemanticAgent({
      policy,
      factory: fakeFactory(calls),
      secrets: ["literal-secret-value"],
    })
    await agent.analyze(request({ domain: "security", prompt: "key=literal-secret-value\ncontact ops@example.com" }))
    expect(calls[0]).toBeDefined()
    if (!calls[0]) return
    expect(calls[0].prompt).not.toContain("literal-secret-value")
    expect(calls[0].prompt).not.toContain("ops@example.com")
    expect(calls[0].prompt).toContain("[REDACTED:email]")
    const usage = agent.policy?.()?.usage.find((row) => row.domain === "security")
    expect(usage?.redactions ?? 0).toBeGreaterThan(0)
  })
})

describe("shipped configuration", () => {
  test("the repository's audit matrix resolves to a valid policy with an independent verifier", () => {
    const root = join(import.meta.dir, "../../../../../..")
    const shipped = JSON.parse(readFileSync(join(root, "nocowboy.json"), "utf-8")) as AuditPolicyConfig
    const policy = resolveAuditPolicy({ effective: shipped, global: shipped, capabilities })
    expect(policy.problems).toEqual([])
    expect(policy.verifier.status).toBe("ok")
    for (const domain of AUDIT_DOMAINS) {
      const resolved = policy.domains[domain]
      expect(resolved).toBeDefined()
      expect(resolved?.status).toBe("ok")
    }
    // Visual domains must run on a model that can see the screenshots they audit.
    expect(policy.domains["ui-ux"]?.effective.image).toBe(true)
    expect(policy.domains.design?.effective.image).toBe(true)
    // The verifier shares no vendor with the model that produced the finding.
    expect(policy.domains["ui-ux"]?.effective.vendor).not.toBe(policy.verifier.model?.vendor)
    expect(policy.domains.security?.effective.vendor).not.toBe(policy.verifier.model?.vendor)
  })
})

describe("shipped configuration", () => {
  test("the repository's audit matrix resolves to a valid policy with an independent verifier", () => {
    const root = join(import.meta.dir, "../../../../../..")
    const shipped = JSON.parse(readFileSync(join(root, "nocowboy.json"), "utf-8")) as AuditPolicyConfig
    const policy = resolveAuditPolicy({ effective: shipped, global: shipped, capabilities })
    expect(policy.problems).toEqual([])
    expect(policy.verifier.status).toBe("ok")
    for (const domain of AUDIT_DOMAINS) {
      const resolved = policy.domains[domain]
      expect(resolved).toBeDefined()
      expect(resolved?.status).toBe("ok")
    }
    // Visual domains must run on a model that can see the screenshots they audit.
    expect(policy.domains["ui-ux"]?.effective.image).toBe(true)
    expect(policy.domains.design?.effective.image).toBe(true)
    // The verifier shares no vendor with the model that produced the finding.
    expect(policy.domains["ui-ux"]?.effective.vendor).not.toBe(policy.verifier.model?.vendor)
    expect(policy.domains.security?.effective.vendor).not.toBe(policy.verifier.model?.vendor)
  })
})
