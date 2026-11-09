import { describe, expect, test } from "bun:test"
import {
  AuditPolicyBlocked,
  createPolicySemanticAgent,
  redactForEgress,
  resolveAuditPolicy,
  resolveEgress,
  secretValuesFromEnv,
  type AuditModelRef,
  type AuditPolicyConfig,
  type EgressTarget,
} from "@/nocowboy/audit/policy"
import { staticCapabilities, type ModelCapability } from "@/nocowboy/audit/policy/capability"
import type { SemanticAgent, SemanticAgentRequest } from "@/nocowboy/audit/semantic/runner"

const CAPABILITIES: Record<string, ModelCapability> = {
  "deepseek/deepseek-flash": { image: true, version: "2026-01-17" },
  "deepseek/deepseek-v4-pro": { image: false, version: "2026-01-01" },
  "openrouter/qwen/qwen3.8-flash": { image: true, version: "2026-02-02" },
}

const capabilities = staticCapabilities(CAPABILITIES)

function target(provider: string, model: string, vendor: string): EgressTarget {
  return { provider, model, vendor }
}

function config(audit: NonNullable<AuditPolicyConfig["audit"]>, extra: Partial<AuditPolicyConfig> = {}): AuditPolicyConfig {
  return { audit, agent: { reviewer: { model: "deepseek/deepseek-flash" } }, ...extra }
}

function resolve(audit: NonNullable<AuditPolicyConfig["audit"]>, extra: Partial<AuditPolicyConfig> = {}) {
  return resolveAuditPolicy({ effective: config(audit, extra), capabilities })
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

function fakeFactory(seen: string[]) {
  return {
    create({ model }: { domain: string; model: AuditModelRef }): SemanticAgent {
      return {
        async analyze(input: SemanticAgentRequest) {
          seen.push(input.prompt)
          return []
        },
      }
    },
  }
}

describe("egress rule", () => {
  test("the default regime allows any provider and redacts by default", () => {
    const policy = resolveEgress(undefined)
    expect(policy.regime).toBe("default")
    expect(policy.redact).toBe(true)
    expect(policy.check(target("openrouter", "qwen/qwen3.8-flash", "qwen")).ok).toBe(true)
  })

  test("an explicit opt-out disables redaction outside the 152-ФЗ regime", () => {
    expect(resolveEgress({ redact: false }).redact).toBe(false)
  })

  test("a deny list refuses a provider by provider, vendor or model name", () => {
    const policy = resolveEgress({ deny_providers: ["qwen"] })
    expect(policy.check(target("openrouter", "qwen/qwen3.8-flash", "qwen")).ok).toBe(false)
    expect(policy.check(target("deepseek", "deepseek-flash", "deepseek")).ok).toBe(true)
  })

  test("an allowlist narrows the usable providers", () => {
    const policy = resolveEgress({ allow_providers: ["deepseek"] })
    const denied = policy.check(target("openrouter", "qwen/qwen3.8-flash", "qwen"))
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.reason).toContain("allowlist")
    expect(policy.check(target("deepseek", "deepseek-flash", "deepseek")).ok).toBe(true)
  })
})

describe("152-ФЗ regime", () => {
  test("a foreign provider is refused with an explicit reason", () => {
    const policy = resolveEgress({ regime: "152-fz", domestic_providers: ["deepseek"] })
    expect(policy.regime).toBe("152-fz")
    expect(policy.redact).toBe(true)
    const denied = policy.check(target("openrouter", "qwen/qwen3.8-flash", "qwen"))
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.reason).toContain("foreign provider")
    expect(denied.reason).toContain("152-ФЗ")
  })

  test("a domestic provider is allowed", () => {
    const policy = resolveEgress({ regime: "152-fz", domestic_providers: ["deepseek"] })
    expect(policy.check(target("deepseek", "deepseek-flash", "deepseek")).ok).toBe(true)
  })

  test("an aggregator is allowed when its real vendor is domestic", () => {
    const policy = resolveEgress({ regime: "152-fz", domestic_providers: ["qwen"] })
    expect(policy.check(target("openrouter", "qwen/qwen3.8-flash", "qwen")).ok).toBe(true)
  })

  test("redaction cannot be disabled in the 152-ФЗ regime", () => {
    expect(resolveEgress({ regime: "152-fz", redact: false, domestic_providers: ["deepseek"] }).redact).toBe(true)
  })

  test("a prompt-training model is refused when the user hides such models", () => {
    const policy = resolveEgress(undefined, { denyPromptTraining: true })
    const denied = policy.check(target("deepseek", "deepseek-flash", "deepseek"), { image: false, mayTrainOnPrompts: true })
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.reason).toContain("may train on prompts")
    expect(policy.check(target("deepseek", "deepseek-flash", "deepseek"), { image: false }).ok).toBe(true)
  })

  test("hide_prompt_training_models reaches the egress rule", () => {
    const policy = resolve({}, { hide_prompt_training_models: true })
    expect(policy.egress.denyPromptTraining).toBe(true)
    expect(policy.egress.describe).toContain("prompt-training models denied")
  })

  test("a 152-ФЗ project with no domestic provider is a policy problem, not an open gate", () => {
    const policy = resolve({ egress: { regime: "152-fz" } })
    expect(policy.problems.join("\n")).toContain("domestic_providers is empty")
  })
})

describe("policy egress in the resolver", () => {
  test("a foreign domain becomes unchecked under 152-ФЗ, never clean", () => {
    const policy = resolve({
      semantic: { model: "deepseek/deepseek-flash" },
      domains: { "ui-ux": { model: "openrouter/qwen/qwen3.8-flash" } },
      verify: { model: "openrouter/qwen/qwen3.8-flash" },
      egress: { regime: "152-fz", domestic_providers: ["deepseek"] },
    })
    const ui = policy.domains["ui-ux"]
    expect(ui).toBeDefined()
    if (!ui) return
    expect(ui.status).toBe("unchecked")
    expect(ui.reason ?? "").toContain("foreign provider")
    expect(policy.domains.security?.status).toBe("ok")
    expect(policy.verifier.status).toBe("unavailable")
    expect(policy.verifier.reason ?? "").toContain("foreign provider")
  })
})

describe("secret redaction before the model", () => {
  test("secretValuesFromEnv collects secret-named values and ignores noise", () => {
    const values = secretValuesFromEnv({
      NOCOWBOY_API_KEY: "sk-live-1234567890",
      GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz",
      DATABASE_PASSWORD: "correct-horse-battery",
      HOME: "/home/user",
      SHORT_TOKEN: "abc",
    })
    expect(values).toContain("sk-live-1234567890")
    expect(values).toContain("ghp_abcdefghijklmnopqrstuvwxyz")
    expect(values).toContain("correct-horse-battery")
    expect(values.some((value) => value.includes("/home/user"))).toBe(false)
    expect(values.some((value) => value === "abc")).toBe(false)
  })

  test("a name that merely contains 'key' or 'token' is not a secret", () => {
    const values = secretValuesFromEnv({
      TOKENIZERS_PARALLELISM: "false",
      KEYBOARD_LAYOUT: "us-qwerty",
      MONKEY_MODE: "enabled-mode",
      AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMIK7MDENGbPxRfiCY",
    })
    expect(values).toContain("wJalrXUtnFEMIK7MDENGbPxRfiCY")
    expect(values.some((value) => value === "false")).toBe(false)
    expect(values.some((value) => value === "us-qwerty")).toBe(false)
    expect(values.some((value) => value === "enabled-mode")).toBe(false)
  })

  test("an ordinary word from the environment is never replaced in a prompt", () => {
    const secrets = secretValuesFromEnv({ TOKENIZERS_PARALLELISM: "false" })
    const redacted = redactForEgress("if (enabled === false) return", secrets)
    expect(redacted.text).toBe("if (enabled === false) return")
    expect(redacted.valueRedactions).toBe(0)
  })

  test("a provider token, a .env line and a literal secret are removed", () => {
    const prompt = [
      "const key = 'sk-live-1234567890abcdef'",
      "OPENAI_API_KEY=abc123def456ghi789",
      "value: my-literal-secret-value",
    ].join("\n")
    const redacted = redactForEgress(prompt, ["my-literal-secret-value"])
    expect(redacted.text).not.toContain("sk-live-1234567890abcdef")
    expect(redacted.text).not.toContain("abc123def456ghi789")
    expect(redacted.text).not.toContain("my-literal-secret-value")
    expect(redacted.valueRedactions).toBeGreaterThan(0)
  })

  test("PII is removed: e-mail, Russian phone and card number", () => {
    const prompt = [
      "contact: dev@example.com",
      "phone: +7 (999) 123-45-67",
      "card: 4111 1111 1111 1111",
    ].join("\n")
    const redacted = redactForEgress(prompt)
    expect(redacted.text).not.toContain("dev@example.com")
    expect(redacted.text).not.toContain("999) 123-45-67")
    expect(redacted.text).not.toContain("4111 1111 1111 1111")
    expect(redacted.piiRedactions).toBe(3)
    expect(redacted.text).toContain("[REDACTED:email]")
    expect(redacted.text).toContain("[REDACTED:phone]")
    expect(redacted.text).toContain("[REDACTED:card]")
  })

  test("redaction is deterministic so the prompt hash stays comparable", () => {
    const prompt = "contact dev@example.com with sk-live-1234567890abcdef"
    const first = redactForEgress(prompt, ["sk-live-1234567890abcdef"])
    const second = redactForEgress(prompt, ["sk-live-1234567890abcdef"])
    expect(first.text).toBe(second.text)
  })

  test("the router never lets a secret or PII reach the provider", async () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-flash" } })
    const seen: string[] = []
    const agent = createPolicySemanticAgent({
      policy,
      factory: fakeFactory(seen),
      secrets: ["my-literal-secret-value"],
    })
    await agent.analyze(
      request({
        domain: "security",
        prompt: [
          "token: my-literal-secret-value",
          "mail: ops@example.com",
          "OPENAI_API_KEY=abc123def456ghi789",
        ].join("\n"),
      }),
    )
    expect(seen).toHaveLength(1)
    const sent = seen[0] ?? ""
    expect(sent).not.toContain("my-literal-secret-value")
    expect(sent).not.toContain("ops@example.com")
    expect(sent).not.toContain("abc123def456ghi789")
    const usage = agent.policy?.()?.usage.find((row) => row.domain === "security")
    expect(usage?.redactions ?? 0).toBeGreaterThan(0)
    expect(usage?.promptHash).toMatch(/^[a-f0-9]{64}$/)
  })

  test("PII is counted once in the domain's redaction total", async () => {
    const policy = resolve({ semantic: { model: "deepseek/deepseek-flash" } })
    const seen: string[] = []
    const agent = createPolicySemanticAgent({ policy, factory: fakeFactory(seen) })
    await agent.analyze(request({ domain: "security", prompt: "mail: ops@example.com" }))
    const usage = agent.policy?.()?.usage.find((row) => row.domain === "security")
    expect(seen[0]).toBe("mail: [REDACTED:email]")
    expect(usage?.redactions).toBe(1)
  })

  test("a redaction-disabled policy still refuses the 152-ФЗ regime", () => {
    const policy = resolve({
      semantic: { model: "openrouter/qwen/qwen3.8-flash" },
      verify: { model: "deepseek/deepseek-flash" },
      egress: { regime: "152-fz", domestic_providers: ["deepseek"], redact: false },
    })
    expect(policy.egress.redact).toBe(true)
    expect(policy.domains.security?.status).toBe("unchecked")
  })
})

describe("live refusal", () => {
  test("the router refuses a domain the egress rule denies", async () => {
    const policy = resolve({
      semantic: { model: "openrouter/qwen/qwen3.8-flash" },
      verify: { model: "deepseek/deepseek-flash" },
      egress: { regime: "152-fz", domestic_providers: ["deepseek"] },
    })
    const seen: string[] = []
    const agent = createPolicySemanticAgent({ policy, factory: fakeFactory(seen) })
    let error: unknown
    try {
      await agent.analyze(request({ domain: "security" }))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(AuditPolicyBlocked)
    expect(seen).toHaveLength(0)
    const summary = agent.policy?.()
    expect(summary?.regime).toBe("152-fz")
    expect(summary?.unchecked.some((row) => row.domain === "security")).toBe(true)
  })
})
