import { describe, expect, test } from "bun:test"
import {
  createLiveVerifierRunner,
  parseVerifierDecision,
  renderVerifierPrompt,
  VerifierResponseError,
  VerifierTimeoutError,
  type VerifierTransport,
  type VerifierTransportRequest,
  type VerifierTransportResult,
} from "../../../../src/nocowboy/audit/verify/live"
import {
  resolveVerifierConfig,
  verifierPermission,
  verifyFindings,
  type VerifierConfig,
  type VerifierIdentity,
} from "../../../../src/nocowboy/audit/verify/verifier"
import type { ReproResult, ReproRunner } from "../../../../src/nocowboy/audit/verify/repro"
import { finding } from "../fixtures"

const DETECTOR: VerifierIdentity = { agent: "audit-semantic", model: "deepseek/deepseek-v4-flash" }
const REVIEWER = { name: "reviewer", model: "moonshotai/kimi-k3", permission: verifierPermission() }

function config(settings: Parameters<typeof resolveVerifierConfig>[0]["settings"] = {}): VerifierConfig {
  return resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings })
}

function reproResult(status: ReproResult["status"] = "completed"): ReproResult {
  return {
    command: "bun scripts/quality-ratchet.ts",
    status,
    exitCode: status === "completed" ? 1 : null,
    stdout: "ratchet: as-any count grew",
    stderr: "",
    durationMs: 12,
    timedOut: status === "timed-out",
  }
}

function fakeRepro(result: ReproResult): ReproRunner {
  return { run: async () => result }
}

function fakeTransport(
  handler: (request: VerifierTransportRequest) => string | Error | VerifierTransportResult | Promise<string | Error | VerifierTransportResult>,
) {
  const requests: VerifierTransportRequest[] = []
  const transport: VerifierTransport = {
    async call(request) {
      requests.push(request)
      const output = await handler(request)
      if (output instanceof Error) throw output
      return typeof output === "string" ? { text: output } : output
    },
  }
  return { transport, requests }
}

function decisionJson(verdict: "confirmed" | "rejected", evidence: string[], reason?: string): string {
  return JSON.stringify({ verdict, evidence, ...(reason ? { reason } : {}) })
}

describe("parseVerifierDecision (trust boundary)", () => {
  test("accepts a valid confirmed verdict", () => {
    expect(
      parseVerifierDecision(decisionJson("confirmed", ["src/foo.ts:10 contains `as any`"], "reproduced")),
    ).toEqual({
      verdict: "confirmed",
      evidence: ["src/foo.ts:10 contains `as any`"],
      reason: "reproduced",
    })
  })

  test("unwraps a fenced JSON answer", () => {
    const text = "Here is my verdict:\n```json\n" + decisionJson("rejected", ["line 10 is a comment"], "no defect") + "\n```"
    expect(parseVerifierDecision(text)).toEqual({
      verdict: "rejected",
      evidence: ["line 10 is a comment"],
      reason: "no defect",
    })
  })

  test("rejects a malformed answer instead of inventing a verdict", () => {
    expect(() => parseVerifierDecision("")).toThrow(VerifierResponseError)
    expect(() => parseVerifierDecision("not json at all")).toThrow(VerifierResponseError)
    expect(() => parseVerifierDecision(JSON.stringify({ verdict: "maybe", evidence: ["x"] }))).toThrow(
      /confirmed.*rejected/,
    )
    expect(() => parseVerifierDecision(JSON.stringify({ verdict: "confirmed" }))).toThrow(/evidence/)
    expect(() => parseVerifierDecision(JSON.stringify({ verdict: "confirmed", evidence: [42] }))).toThrow(
      /string/,
    )
  })

  test("never accepts a model-provided attestation", () => {
    const decision = parseVerifierDecision(
      JSON.stringify({
        verdict: "confirmed",
        evidence: ["observed at src/foo.ts:10"],
        attestation: { witness: "the model", at: "2026-11-08T00:00:00.000Z" },
      }),
    )
    expect(decision.attestation).toBeUndefined()
  })
})

describe("renderVerifierPrompt", () => {
  test("shows the claim, forbids restating detector evidence, and asks for a witness-free JSON verdict", () => {
    const prompt = renderVerifierPrompt({
      finding: finding(),
      verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
      repro: reproResult(),
    })
    expect(prompt).toContain("independent adversarial verifier")
    expect(prompt).toContain("packages/opencode/src/foo.ts")
    expect(prompt).toContain("detector's own evidence is NOT proof")
    expect(prompt).toContain("You are not a human spot-check")
    expect(prompt).toContain('"verdict":"confirmed"|"rejected"')
    expect(prompt).toContain("status: completed")
  })
})

describe("createLiveVerifierRunner", () => {
  test("runs the transport with the repro outcome and returns the parsed verdict", async () => {
    const { transport, requests } = fakeTransport(() =>
      decisionJson("confirmed", ["src/foo.ts:10 contains `as any`"], "reproduced"),
    )
    const runner = createLiveVerifierRunner({ config: config(), transport })
    const decision = await runner.verify({
      finding: finding(),
      verifier: config().verifier,
      repro: reproResult(),
      readOnly: true,
    })
    expect(decision.verdict).toBe("confirmed")
    expect(decision.evidence).toEqual(["src/foo.ts:10 contains `as any`"])
    expect(requests).toHaveLength(1)
    expect(requests[0]!.repro?.status).toBe("completed")
  })

  test("retries a failing transport and succeeds within the budget", async () => {
    let calls = 0
    const { transport } = fakeTransport(() => {
      calls += 1
      if (calls === 1) return new Error("provider hiccup")
      return decisionJson("rejected", ["the cited line is a comment"], "no defect")
    })
    const runner = createLiveVerifierRunner({ config: config({ retries: 2 }), transport })
    const decision = await runner.verify({ finding: finding(), verifier: config().verifier, readOnly: true })
    expect(calls).toBe(2)
    expect(decision.verdict).toBe("rejected")
  })

  test("times out a hanging transport after the bound", async () => {
    const { transport } = fakeTransport(() => new Promise<VerifierTransportResult>(() => {}))
    const runner = createLiveVerifierRunner({ config: config({ timeout_ms: 20, retries: 0 }), transport })
    await expect(runner.verify({ finding: finding(), verifier: config().verifier, readOnly: true })).rejects.toThrow(
      VerifierTimeoutError,
    )
  })
})

describe("verifyFindings with the live verifier", () => {
  test("splits confirmed and rejected findings and computes precision", async () => {
    const real = finding({ symbol: "real", message: "real finding" })
    const fake = finding({ symbol: "fake", message: "fabricated finding" })
    const { transport, requests } = fakeTransport((request) =>
      request.finding.id === real.id
        ? decisionJson("confirmed", ["src/foo.ts:10 contains `as any`"], "reproduced")
        : decisionJson("rejected", ["the cited line is a comment"], "the detector fabricated the finding"),
    )
    const report = await verifyFindings({
      findings: [real, fake],
      config: config(),
      runner: createLiveVerifierRunner({ config: config(), transport }),
      repro: fakeRepro(reproResult()),
    })

    expect(requests).toHaveLength(2)
    expect(report.confirmed.map((item) => item.id)).toEqual([real.id])
    expect(report.rejected.map((item) => item.finding.id)).toEqual([fake.id])
    expect(report.rejected[0]!.verdict.reason).toBe("the detector fabricated the finding")
    expect(report.precision).toBe(0.5)
  })

  test("an evidence-free model confirmation is rejected, never confirmed", async () => {
    const { transport } = fakeTransport(() => decisionJson("confirmed", []))
    const report = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner: createLiveVerifierRunner({ config: config(), transport }),
      repro: fakeRepro(reproResult()),
    })
    expect(report.confirmed).toEqual([])
    expect(report.rejected[0]!.verdict.reason).toContain("without evidence")
  })

  test("a timed-out repro and a changed tree are not proof", async () => {
    const confirmed = () => decisionJson("confirmed", ["the verifier read the line"], "looks real")

    const timedOut = fakeTransport(confirmed)
    const timedOutReport = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner: createLiveVerifierRunner({ config: config(), transport: timedOut.transport }),
      repro: fakeRepro(reproResult("timed-out")),
    })
    expect(timedOutReport.confirmed).toEqual([])
    expect(timedOutReport.rejected[0]!.verdict.reason).toContain("timed out")

    const changed = fakeTransport(confirmed)
    const changedReport = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner: createLiveVerifierRunner({ config: config(), transport: changed.transport }),
      repro: fakeRepro(reproResult("write-violation")),
    })
    expect(changedReport.confirmed).toEqual([])
    expect(changedReport.rejected[0]!.verdict.reason).toContain("read-only")
    // The write violation rejects before the model is even consulted.
    expect(changed.requests).toHaveLength(0)
  })

  test("a model error after the last retry is unverified, not rejected, and the run continues", async () => {
    const real = finding({ symbol: "real", message: "real finding" })
    const failing = fakeTransport((request) =>
      request.finding.id === real.id
        ? new Error("provider unavailable")
        : decisionJson("rejected", ["the line is a comment"], "no defect"),
    )
    const report = await verifyFindings({
      findings: [real, finding({ symbol: "fake", message: "fabricated" })],
      config: config({ retries: 0 }),
      runner: createLiveVerifierRunner({ config: config({ retries: 0 }), transport: failing.transport }),
      repro: fakeRepro(reproResult()),
    })
    expect(report.unverified.map((item) => item.finding.id)).toEqual([real.id])
    expect(report.unverified[0]!.reason).toContain("provider unavailable")
    expect(report.rejected).toHaveLength(1)
    expect(report.precision).toBe(0)
  })
})

describe("live verifier independence", () => {
  test("refuses a live verifier that shares the detector agent or model", () => {
    expect(() =>
      resolveVerifierConfig({ agent: { ...REVIEWER, name: DETECTOR.agent }, detector: DETECTOR, settings: {} }),
    ).toThrow(/matches the detector agent/)
    expect(() =>
      resolveVerifierConfig({ agent: { ...REVIEWER, model: DETECTOR.model }, detector: DETECTOR, settings: {} }),
    ).toThrow(/matches the detector model/)
  })

  test("the live verifier verdict records a different agent and model from the detector", async () => {
    const { transport } = fakeTransport(() => decisionJson("rejected", ["no defect"], "not reproduced"))
    const cfg = config()
    const report = await verifyFindings({
      findings: [finding()],
      config: cfg,
      runner: createLiveVerifierRunner({ config: cfg, transport }),
    })
    const verdict = report.rejected[0]!.verdict
    expect(verdict.verifier.agent).not.toBe(DETECTOR.agent)
    expect(verdict.verifier.model).not.toBe(DETECTOR.model)
  })
})
