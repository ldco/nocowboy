import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runVerify } from "../../../../src/cli/cmd/audit"
import type { VerifierTransport } from "../../../../src/nocowboy/audit/verify/live"
import { resolveAuditPolicy } from "../../../../src/nocowboy/audit/policy/models"
import { staticCapabilities } from "../../../../src/nocowboy/audit/policy/capability"
import { finding } from "../fixtures"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeJson(value: unknown): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-audit-verify-"))
  roots.push(root)
  const file = join(root, "input.json")
  writeFileSync(file, JSON.stringify(value))
  return file
}

function sink() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) } }
}

describe("nocowboy audit verify", () => {
  test("merges independent verdicts, prints precision and separates rejections", async () => {
    const real = finding({ symbol: "real" })
    const alsoReal = finding({ symbol: "also-real", message: "second real finding" })
    const fake = finding({ symbol: "fake", message: "fabricated finding" })
    const input = writeJson([real, alsoReal, fake])
    const attestations = writeJson({
      verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "confirmed",
          evidence: ["reproduced at src/foo.ts:10"],
          witness: "nikita",
          at: "2026-11-06T20:00:00.000Z",
        },
        {
          findingId: alsoReal.id,
          verdict: "confirmed",
          evidence: ["reproduced with the ratchet script"],
          witness: "nikita",
          at: "2026-11-06T20:01:00.000Z",
        },
        {
          findingId: fake.id,
          verdict: "rejected",
          evidence: ["the cited line has no match"],
          reason: "the detector fabricated the finding",
          witness: "nikita",
          at: "2026-11-06T20:02:00.000Z",
        },
      ],
    })

    const jsonSink = sink()
    const code = await runVerify(
      { input, attestations, repro: false, json: true },
      jsonSink.io,
      { settings: { agent: "reviewer" } },
    )
    expect(code).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as {
      confirmed: Array<{ id: string }>
      rejected: Array<{ finding: { id: string }; verdict: { reason: string } }>
      precision: number
      totals: { findings: number; confirmed: number; rejected: number; unverified: number }
    }
    expect(payload.confirmed.map((item) => item.id)).toEqual([real.id, alsoReal.id])
    expect(payload.rejected).toHaveLength(1)
    expect(payload.rejected[0]!.finding.id).toBe(fake.id)
    expect(payload.rejected[0]!.verdict.reason).toBe("the detector fabricated the finding")
    expect(payload.precision).toBeCloseTo(2 / 3, 10)
    expect(payload.totals).toEqual({ findings: 3, confirmed: 2, rejected: 1, unverified: 0 })

    const textSink = sink()
    expect(
      await runVerify({ input, attestations, repro: false }, textSink.io, { settings: { agent: "reviewer" } }),
    ).toBe(0)
    const text = textSink.out.join("")
    expect(text).toContain("precision: 0.67 (2 confirmed / 1 rejected)")
    expect(text).toContain("rejected (not in the main report): 1")
    expect(text).toContain("reason: the detector fabricated the finding")
  })

  test("a findings-only run reports them as unverified, not silently confirmed", async () => {
    const input = writeJson([finding()])
    const attestations = writeJson({
      verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [],
    })
    const jsonSink = sink()
    expect(
      await runVerify({ input, attestations, repro: false, json: true }, jsonSink.io, {
        settings: { agent: "reviewer" },
      }),
    ).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as { confirmed: unknown[]; unverified: unknown[]; precision: null }
    expect(payload.confirmed).toEqual([])
    expect(payload.unverified).toHaveLength(1)
    expect(payload.precision).toBeNull()
  })

  test("a policy whose verifier is not independent refuses the live run", async () => {
    const input = writeJson([finding()])
    const policy = resolveAuditPolicy({
      effective: {
        audit: { semantic: { model: "deepseek/deepseek-flash" }, verify: { model: "deepseek/deepseek-flash" } },
      },
      capabilities: staticCapabilities({ "deepseek/deepseek-flash": { image: true } }),
    })
    expect(policy.verifier.status).toBe("unavailable")
    const s = sink()
    const code = await runVerify({ input, repro: false }, s.io, {
      settings: { agent: "reviewer" },
      detector: { agent: "audit-semantic", model: "deepseek/deepseek-flash" },
      policy,
    })
    expect(code).toBe(1)
    expect(s.err.join("")).toContain("matches the detector")
  })

  test("without --attestations it needs a detector identity and rejects malformed attestation files", async () => {
    const input = writeJson([finding()])
    const missing = sink()
    expect(
      await runVerify({ input, repro: false }, missing.io, {
        settings: { agent: "reviewer" },
        loadSemanticSettings: async () => undefined,
      }),
    ).toBe(1)
    expect(missing.err.join("")).toContain("detector identity")

    const bad = writeJson({ attestations: [{ findingId: finding().id }] })
    const malformed = sink()
    expect(await runVerify({ input, attestations: bad, repro: false }, malformed.io)).toBe(1)
    expect(malformed.err.join("")).toContain("verdict")

    const noIdentities = writeJson({ attestations: [] })
    const unidentified = sink()
    expect(await runVerify({ input, attestations: noIdentities, repro: false }, unidentified.io)).toBe(1)
    expect(unidentified.err.join("")).toContain("detector identity")
  })

  test("audit.verify allow_repro=false disables repro execution", async () => {
    const real = finding()
    const input = writeJson([real])
    const attestations = writeJson({
      verifier: { agent: "reviewer" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "confirmed",
          evidence: ["checked by the reviewer agent"],
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    })
    let reproCalls = 0
    const repro = {
      run: async () => {
        reproCalls += 1
        return {
          command: real.repro,
          status: "completed" as const,
          exitCode: 1,
          stdout: "",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        }
      },
    }
    const jsonSink = sink()
    const code = await runVerify({ input, attestations, repro: true, json: true }, jsonSink.io, {
      settings: { agent: "reviewer", allow_repro: false },
      repro,
    })
    expect(code).toBe(0)
    expect(reproCalls).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as { confirmed: unknown[] }
    expect(payload.confirmed).toHaveLength(1)
  })

  test("audit.verify repro_timeout_ms reaches the repro runner", async () => {
    const real = finding()
    const input = writeJson([real])
    const attestations = writeJson({
      verifier: { agent: "reviewer" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "confirmed",
          evidence: ["checked by the reviewer agent"],
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    })
    const timeouts: number[] = []
    const repro = {
      run: async (request: { command: string; timeoutMs?: number }) => {
        timeouts.push(request.timeoutMs ?? -1)
        return {
          command: request.command,
          status: "completed" as const,
          exitCode: 1,
          stdout: "",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        }
      },
    }
    const jsonSink = sink()
    const code = await runVerify({ input, attestations, json: true }, jsonSink.io, {
      settings: { agent: "reviewer", repro_timeout_ms: 4_321 },
      repro,
    })
    expect(code).toBe(0)
    expect(timeouts).toEqual([4_321])
  })

  test("audit.verify.model is used when the attestation names no model", async () => {
    const real = finding()
    const input = writeJson([real])
    const attestations = writeJson({
      verifier: { agent: "reviewer" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "rejected",
          evidence: ["the cited line is a comment"],
          reason: "fabricated finding",
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    })
    const jsonSink = sink()
    const code = await runVerify({ input, attestations, repro: false, json: true }, jsonSink.io, {
      settings: { agent: "reviewer", model: "acme/fallback-model" },
    })
    expect(code).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as {
      rejected: Array<{ verdict: { verifier: { model: string } } }>
    }
    expect(payload.rejected[0]!.verdict.verifier.model).toBe("acme/fallback-model")
  })

  test("an attested verifier model takes precedence over the config model", async () => {
    const real = finding()
    const input = writeJson([real])
    const attestations = writeJson({
      verifier: { agent: "reviewer", model: "acme/attested-model" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "rejected",
          evidence: ["the cited line is a comment"],
          reason: "fabricated finding",
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    })
    const jsonSink = sink()
    const code = await runVerify({ input, attestations, repro: false, json: true }, jsonSink.io, {
      settings: { agent: "reviewer", model: "acme/config-model" },
    })
    expect(code).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as {
      rejected: Array<{ verdict: { verifier: { model: string } } }>
    }
    expect(payload.rejected[0]!.verdict.verifier.model).toBe("acme/attested-model")
  })

  test("settings loaded from the project config drive allow_repro and the model", async () => {
    const real = finding()
    const input = writeJson([real])
    const attestations = writeJson({
      verifier: { agent: "reviewer" },
      detector: { agent: "worker", model: "deepseek/deepseek-v4-flash" },
      attestations: [
        {
          findingId: real.id,
          verdict: "rejected",
          evidence: ["the cited line is a comment"],
          reason: "fabricated finding",
          witness: "reviewer",
          at: "2026-11-06T20:00:00.000Z",
        },
      ],
    })
    let reproCalls = 0
    const repro = {
      run: async () => {
        reproCalls += 1
        throw new Error("repro must be disabled by audit.verify.allow_repro")
      },
    }
    const jsonSink = sink()
    const code = await runVerify({ input, attestations, json: true }, jsonSink.io, {
      loadSettings: async () => ({ model: "acme/config-model", allow_repro: false, repro_timeout_ms: 1_234 }),
      repro,
    })
    expect(code).toBe(0)
    expect(reproCalls).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as {
      rejected: Array<{ verdict: { verifier: { model: string } } }>
    }
    expect(payload.rejected[0]!.verdict.verifier.model).toBe("acme/config-model")
  })
})

const DETECTOR = { agent: "audit-semantic", model: "deepseek/deepseek-v4-flash" }

function completedRepro() {
  return {
    run: async (request: { command: string }) => ({
      command: request.command,
      status: "completed" as const,
      exitCode: 1,
      stdout: "ratchet: as-any count grew",
      stderr: "",
      durationMs: 1,
      timedOut: false,
    }),
  }
}

function liveTransport(confirmId: string): VerifierTransport {
  return {
    async call(request) {
      if (request.finding.id === confirmId) {
        return {
          text: JSON.stringify({
            verdict: "confirmed",
            evidence: ["src/foo.ts:10 contains `as any`"],
            reason: "reproduced at the cited line",
          }),
        }
      }
      return {
        text: JSON.stringify({
          verdict: "rejected",
          evidence: ["the cited line is a comment"],
          reason: "the detector fabricated the finding",
        }),
      }
    },
  }
}

describe("nocowboy audit verify — live path (no --attestations)", () => {
  test("confirms and rejects hypothesis findings and computes precision", async () => {
    const real = finding({ symbol: "real" })
    const fake = finding({ symbol: "fake", message: "fabricated finding" })
    const input = writeJson([real, fake])
    const out = sink()
    const code = await runVerify({ input, repro: true, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: DETECTOR,
      transport: liveTransport(real.id),
      repro: completedRepro(),
    })
    expect(code).toBe(0)
    const payload = JSON.parse(out.out.join("")) as {
      confirmed: Array<{ id: string }>
      rejected: Array<{ finding: { id: string }; verdict: { reason: string; verifier: { agent: string; model: string } } }>
      precision: number
      unverified: unknown[]
    }
    expect(payload.confirmed.map((item) => item.id)).toEqual([real.id])
    expect(payload.rejected.map((item) => item.finding.id)).toEqual([fake.id])
    expect(payload.rejected[0]!.verdict.reason).toBe("the detector fabricated the finding")
    expect(payload.precision).toBe(0.5)
    expect(payload.unverified).toEqual([])
    // Independence is recorded in every verdict.
    expect(payload.rejected[0]!.verdict.verifier.agent).toBe("reviewer")
    expect(payload.rejected[0]!.verdict.verifier.model).toBe("moonshotai/kimi-k3")
  })

  test("reads the detector identity from the findings envelope", async () => {
    const real = finding()
    const input = writeJson({ detector: DETECTOR, findings: [real] })
    const out = sink()
    const code = await runVerify({ input, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      transport: liveTransport(real.id),
      repro: completedRepro(),
    })
    expect(code).toBe(0)
    const payload = JSON.parse(out.out.join("")) as { confirmed: unknown[]; precision: number }
    expect(payload.confirmed).toHaveLength(1)
    expect(payload.precision).toBe(1)
  })

  test("accepts --detector <agent>:<provider/model>", async () => {
    const real = finding()
    const input = writeJson([real])
    const out = sink()
    const code = await runVerify(
      { input, detector: "audit-semantic:deepseek/deepseek-v4-flash", json: true },
      out.io,
      {
        settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
        transport: liveTransport(real.id),
        repro: completedRepro(),
      },
    )
    expect(code).toBe(0)
    expect((JSON.parse(out.out.join("")) as { confirmed: unknown[] }).confirmed).toHaveLength(1)
  })

  test("falls back to audit.semantic.model for the detector identity", async () => {
    const real = finding()
    const input = writeJson([real])
    const out = sink()
    const code = await runVerify({ input, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      loadSemanticSettings: async () => ({ model: "deepseek/deepseek-v4-flash" }),
      transport: liveTransport(real.id),
      repro: completedRepro(),
    })
    expect(code).toBe(0)
    expect((JSON.parse(out.out.join("")) as { confirmed: unknown[] }).confirmed).toHaveLength(1)
  })

  test("refuses a verifier that shares the detector's agent/model", async () => {
    const input = writeJson([finding()])
    const out = sink()
    const code = await runVerify({ input, repro: false, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      transport: liveTransport("nope"),
      repro: completedRepro(),
    })
    expect(code).toBe(1)
    expect(out.err.join("")).toContain("matches the detector")
  })

  test("a verifier timeout is unverified, not a crash and not a confirmation", async () => {
    const input = writeJson([finding()])
    const out = sink()
    const transport: VerifierTransport = { call: () => new Promise(() => {}) }
    const code = await runVerify({ input, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3", timeout_ms: 20, retries: 0 },
      detector: DETECTOR,
      transport,
      repro: completedRepro(),
    })
    expect(code).toBe(0)
    const payload = JSON.parse(out.out.join("")) as { confirmed: unknown[]; unverified: unknown[]; precision: null }
    expect(payload.confirmed).toEqual([])
    expect(payload.unverified).toHaveLength(1)
    expect(payload.precision).toBeNull()
  })

  test("without a repro a model confirmation is rejected, not confirmed", async () => {
    const real = finding()
    const input = writeJson([real])
    const out = sink()
    const code = await runVerify({ input, repro: false, json: true }, out.io, {
      settings: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      detector: DETECTOR,
      transport: liveTransport(real.id),
      repro: completedRepro(),
    })
    expect(code).toBe(0)
    const payload = JSON.parse(out.out.join("")) as { confirmed: unknown[]; rejected: Array<{ verdict: { reason: string } }> }
    expect(payload.confirmed).toEqual([])
    expect(payload.rejected[0]!.verdict.reason).toContain("no repro was run")
  })

  test("an empty findings payload is a valid no-op without a detector identity", async () => {
    const input = writeJson([])
    const out = sink()
    const code = await runVerify({ input, json: true }, out.io, {
      settings: { agent: "reviewer" },
      loadSemanticSettings: async () => undefined,
    })
    expect(code).toBe(0)
    const payload = JSON.parse(out.out.join("")) as { confirmed: unknown[]; precision: null }
    expect(payload.confirmed).toEqual([])
    expect(payload.precision).toBeNull()
  })
})
