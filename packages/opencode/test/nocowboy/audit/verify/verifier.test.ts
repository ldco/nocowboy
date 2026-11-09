import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Agent } from "../../../../src/agent/agent"
import { renderText } from "../../../../src/nocowboy/audit/report"
import { NoCowboyModelAuthority } from "../../../../src/nocowboy/config/model-authority"
import {
  DEFAULT_VERIFIER_AGENT,
  DEFAULT_VERIFIER_MODEL,
  MAX_REPRO_TIMEOUT_MS,
  VerifierConfigError,
  createAttestationRunner,
  defaultVerifierConfig,
  formatPrecision,
  parseAttestationFile,
  permissionAction,
  renderVerificationText,
  resolveVerifierConfig,
  toVerificationJson,
  validateVerifierConfig,
  verifierPermission,
  verifierSettingsFromConfig,
  verifyFindings,
  type VerifierConfig,
  type VerifierDecision,
  type VerifierRequest,
  type VerifierRunner,
} from "../../../../src/nocowboy/audit/verify/verifier"
import type { ReproResult, ReproRunner } from "../../../../src/nocowboy/audit/verify/repro"
import { disposeAllInstances, provideInstance, provideTestInstance, tmpdir } from "../../../fixture/fixture"
import { finding } from "../fixtures"

afterEach(async () => {
  await disposeAllInstances()
})

const DETECTOR = { agent: "worker", model: "deepseek/deepseek-v4-flash" }
const REVIEWER = { name: "reviewer", model: "moonshotai/kimi-k3", permission: verifierPermission() }

function config(): VerifierConfig {
  return resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings: {} })
}

function recordingRunner(decision: VerifierDecision | ((request: VerifierRequest) => VerifierDecision)) {
  const calls: VerifierRequest[] = []
  const runner: VerifierRunner = {
    async verify(request) {
      calls.push(request)
      return typeof decision === "function" ? decision(request) : decision
    },
  }
  return { calls, runner }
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

describe("verifier configuration (read-only, independent, may run repro)", () => {
  const resolved = config()

  test("is a different agent and a different model from the detector", () => {
    expect(resolved.verifier.agent).not.toBe(resolved.detector.agent)
    expect(resolved.verifier.model).not.toBe(resolved.detector.model)
    expect(validateVerifierConfig(resolved)).toEqual([])
  })

  test("is read-only while still able to run a repro", () => {
    expect(permissionAction(resolved.permission, "edit", "src/index.ts")).toBe("deny")
    expect(permissionAction(resolved.permission, "edit", "*")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "git commit -m x")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "rm -rf build")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "echo hi > out.txt")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "echo hi>out.txt")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "bun test | tee out")).toBe("deny")
    // `2>&1` is output redirection too; the policy denies it rather than
    // pretending the ampersand exception keeps it alive.
    expect(permissionAction(resolved.permission, "bash", "bun test 2>&1")).toBe("deny")
    expect(permissionAction(resolved.permission, "bash", "bun test test/x.test.ts")).toBe("allow")
    expect(permissionAction(resolved.permission, "read", "src/index.ts")).toBe("allow")
  })

  test("carries the repro capability and a bounded timeout", () => {
    expect(resolved.allowRepro).toBe(true)
    expect(resolved.reproTimeoutMs).toBe(120_000)
  })

  test("rejects a verifier that shares the detector's model", () => {
    expect(() =>
      resolveVerifierConfig({
        agent: { ...REVIEWER, model: DETECTOR.model },
        detector: DETECTOR,
        settings: {},
      }),
    ).toThrow(/matches the detector model/)
  })

  test("rejects a verifier that shares the detector's agent", () => {
    expect(() =>
      resolveVerifierConfig({
        agent: { ...REVIEWER, name: DETECTOR.agent },
        detector: DETECTOR,
        settings: {},
      }),
    ).toThrow(/matches the detector agent/)
  })

  test("rejects a writable permission set", () => {
    const writable = [...verifierPermission(), { permission: "edit", pattern: "*", action: "allow" as const }]
    expect(() =>
      resolveVerifierConfig({ agent: { ...REVIEWER, permission: writable }, detector: DETECTOR, settings: {} }),
    ).toThrow(/not read-only/)
  })

  test("rejects a verifier without repro permission or with an invalid timeout", () => {
    expect(() => resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings: { allow_repro: false } })).toThrow(
      /allowed to run a repro/,
    )
    expect(() =>
      resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings: { repro_timeout_ms: 0 } }),
    ).toThrow(/repro timeout/)
    expect(() =>
      resolveVerifierConfig({
        agent: REVIEWER,
        detector: DETECTOR,
        settings: { repro_timeout_ms: MAX_REPRO_TIMEOUT_MS + 1 },
      }),
    ).toThrow(/repro timeout/)
  })

  test("settings override the model and timeout but not the agent descriptor", () => {
    const res = resolveVerifierConfig({
      agent: REVIEWER,
      detector: DETECTOR,
      settings: { model: "moonshotai/kimi-k3-long", repro_timeout_ms: 5_000 },
    })
    expect(res.verifier.model).toBe("moonshotai/kimi-k3-long")
    expect(res.reproTimeoutMs).toBe(5_000)
    expect(() =>
      resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings: { agent: "worker" } }),
    ).toThrow(/does not match/)
  })

  test("reads audit.verify settings out of the resolved project config", () => {
    expect(
      verifierSettingsFromConfig({
        audit: {
          verify: {
            agent: "reviewer",
            model: "acme/v",
            allow_repro: false,
            repro_timeout_ms: 42,
            timeout_ms: 9_000,
            retries: 3,
          },
        },
      }),
    ).toEqual({
      agent: "reviewer",
      model: "acme/v",
      allow_repro: false,
      repro_timeout_ms: 42,
      timeout_ms: 9_000,
      retries: 3,
    })
    expect(verifierSettingsFromConfig({ audit: { verify: {} } })).toBeUndefined()
    expect(verifierSettingsFromConfig({})).toBeUndefined()
  })

  test("accepts a configured read-only ruleset but refuses a writable one", () => {
    const configured = [...verifierPermission(), { permission: "bash", pattern: "git push*", action: "deny" as const }]
    const settings = verifierSettingsFromConfig({ audit: { verify: { permissions: configured } } })
    expect(settings?.permissions).toEqual(configured)

    const res = resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings })
    expect(permissionAction(res.permission, "bash", "git push origin main")).toBe("deny")
    expect(permissionAction(res.permission, "bash", "bun test test/x.test.ts")).toBe("allow")
    expect(permissionAction(res.permission, "edit", "src/index.ts")).toBe("deny")

    const writable = [...verifierPermission(), { permission: "edit", pattern: "*", action: "allow" as const }]
    expect(() =>
      resolveVerifierConfig({ agent: REVIEWER, detector: DETECTOR, settings: { permissions: writable } }),
    ).toThrow(/not read-only/)
  })

  test("the default config is the read-only reviewer preset", () => {
    const res = defaultVerifierConfig(DETECTOR)
    expect(res.verifier.agent).toBe("reviewer")
    expect(validateVerifierConfig(res)).toEqual([])
  })

  test("the verifier default model comes from the model authority", () => {
    const authorityDefault = NoCowboyModelAuthority.format(
      NoCowboyModelAuthority.defaultFor(DEFAULT_VERIFIER_AGENT),
    )
    expect(DEFAULT_VERIFIER_MODEL).toBe(authorityDefault)
    expect(defaultVerifierConfig(DETECTOR).verifier.model).toBe(DEFAULT_VERIFIER_MODEL)
  })

  test("the shipped reviewer agent satisfies the verifier configuration", async () => {
    await using tmp = await tmpdir({ git: true })
    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const reviewer = await Effect.runPromise(
          provideInstance(tmp.path)(Agent.Service.use((svc) => svc.get("reviewer"))).pipe(Effect.provide(Agent.defaultLayer)),
        )
        expect(reviewer).toBeDefined()
        expect(reviewer!.model).toBeDefined()
        const res = resolveVerifierConfig({
          agent: { name: reviewer!.name, model: reviewer!.model!, permission: reviewer!.permission },
          detector: { agent: "audit-detector", model: "audit/detector-model" },
          settings: {},
        })
        expect(validateVerifierConfig(res)).toEqual([])
        expect(permissionAction(res.permission, "edit", "src/index.ts")).toBe("deny")
        expect(permissionAction(res.permission, "bash", "bun test test/x.test.ts")).not.toBe("deny")
      },
    })
  })
})

describe("verifyFindings", () => {
  test("a fabricated finding is rejected and never enters the main report", async () => {
    const fabricated = finding({ message: "Type escape hatch `as any` in src/fabricated.ts", path: "src/fabricated.ts" })
    const { runner } = recordingRunner({
      verdict: "rejected",
      evidence: ["src/fabricated.ts:10 is a comment; the cited pattern is absent"],
      reason: "the detector fabricated the match: the cited line contains no `as any`",
    })
    const report = await verifyFindings({ findings: [fabricated], config: config(), runner })

    expect(report.confirmed).toEqual([])
    expect(report.rejected).toHaveLength(1)
    expect(report.rejected[0]!.verdict.reason).toContain("fabricated")
    expect(report.precision).toBe(0)
    expect(renderText(report.confirmed)).not.toContain(fabricated.message)
    expect(renderVerificationText(report)).toContain("reason: the detector fabricated")
  })

  test("a real finding is confirmed only with verifier evidence", async () => {
    const real = finding()
    const withEvidence = recordingRunner({
      verdict: "confirmed",
      evidence: ["src/foo.ts:10 contains `as any`", "ratchet count grew from 3 to 4"],
      reason: "reproduced at the cited line",
    })
    const report = await verifyFindings({
      findings: [real],
      config: config(),
      runner: withEvidence.runner,
      repro: fakeRepro(reproResult()),
    })
    expect(report.confirmed).toHaveLength(1)
    expect(report.confirmed[0]!.confidence).toBe("confirmed")
    expect(report.confirmed[0]!.evidence).toContain("src/foo.ts:10 contains `as any`")
    expect(report.precision).toBe(1)

    const withoutEvidence = recordingRunner({ verdict: "confirmed", evidence: [] })
    const rejected = await verifyFindings({ findings: [real], config: config(), runner: withoutEvidence.runner })
    expect(rejected.confirmed).toEqual([])
    expect(rejected.rejected[0]!.verdict.reason).toContain("without evidence")
  })

  test("the finding's own evidence never counts as verification proof", async () => {
    const real = finding({ evidence: ["the detector claims this line is bad"] })
    const { runner } = recordingRunner({ verdict: "confirmed", evidence: [] })
    const report = await verifyFindings({ findings: [real], config: config(), runner })
    expect(report.confirmed).toEqual([])
    expect(report.rejected).toHaveLength(1)
  })

  test("a confirmation without a completed repro or attestation is rejected", async () => {
    const real = finding()
    const confirmed = recordingRunner({
      verdict: "confirmed",
      evidence: ["the verifier read the cited line"],
      reason: "looks real",
    })
    const noRepro = await verifyFindings({ findings: [real], config: config(), runner: confirmed.runner })
    expect(noRepro.confirmed).toEqual([])
    expect(noRepro.rejected[0]!.verdict.reason).toContain("no repro was run")

    const timedOut = await verifyFindings({
      findings: [real],
      config: config(),
      runner: confirmed.runner,
      repro: fakeRepro(reproResult("timed-out")),
    })
    expect(timedOut.confirmed).toEqual([])
    expect(timedOut.rejected[0]!.verdict.reason).toContain("timed out")

    // A manual attestation is the documented proof path when repro cannot run.
    const manual = createAttestationRunner([
      {
        findingId: real.id,
        verdict: "confirmed",
        evidence: ["spot-checked at src/foo.ts:10"],
        reason: "checked by hand",
        witness: "nikita",
        at: "2026-11-06T20:00:00.000Z",
      },
    ])
    const attested = await verifyFindings({ findings: [real], config: config(), runner: manual })
    expect(attested.confirmed).toHaveLength(1)
  })

  test("a rejection without a stated reason still carries one", async () => {
    const { runner } = recordingRunner({ verdict: "rejected", evidence: ["could not reproduce"] })
    const report = await verifyFindings({ findings: [finding()], config: config(), runner })
    expect(report.rejected[0]!.verdict.reason.length).toBeGreaterThan(0)
  })

  test("rejected findings have a separate section with their reason", async () => {
    const real = finding({ message: "first finding", symbol: "one" })
    const fake = finding({ message: "second finding", symbol: "two" })
    const { runner } = recordingRunner((request) =>
      request.finding.id === real.id
        ? { verdict: "confirmed", evidence: ["proved at line 10"] }
        : { verdict: "rejected", evidence: ["no defect at the cited line"], reason: "hypothesis was wrong" },
    )
    const report = await verifyFindings({
      findings: [real, fake],
      config: config(),
      runner,
      repro: fakeRepro(reproResult()),
    })
    const text = renderVerificationText(report)
    expect(report.confirmed.map((item) => item.message)).toEqual(["first finding"])
    expect(text).toContain("second finding")
    expect(text).toContain("reason: hypothesis was wrong")
    expect(text).toContain("rejected (not in the main report): 1")
  })

  test("precision is confirmed / (confirmed + rejected) and is printed", async () => {
    const findings = [finding({ symbol: "a" }), finding({ symbol: "b" }), finding({ symbol: "c" })].map((item, index) => ({
      ...item,
      id: item.id,
      message: `finding ${index + 1}`,
    }))
    const { runner } = recordingRunner((request) =>
      request.finding.message === "finding 2"
        ? { verdict: "rejected", evidence: ["not a defect"], reason: "style preference" }
        : { verdict: "confirmed", evidence: ["proved"], reason: "reproduced" },
    )
    const report = await verifyFindings({
      findings,
      config: config(),
      runner,
      repro: fakeRepro(reproResult()),
    })
    expect(report.precision).toBeCloseTo(2 / 3, 10)
    expect(formatPrecision(report)).toBe("0.67 (2 confirmed / 1 rejected)")
    expect(renderVerificationText(report)).toContain("precision: 0.67 (2 confirmed / 1 rejected)")
  })

  test("an undecided run prints n/a instead of dividing by zero", async () => {
    const { runner } = recordingRunner(() => {
      throw new Error("verifier model unavailable")
    })
    const report = await verifyFindings({ findings: [finding()], config: config(), runner })
    expect(report.precision).toBeNull()
    expect(report.unverified).toHaveLength(1)
    expect(report.rejected).toEqual([])
    expect(renderVerificationText(report)).toContain("precision: n/a")
  })

  test("an invalid config fails before the runner is called", async () => {
    const { calls, runner } = recordingRunner({ verdict: "confirmed", evidence: ["x"] })
    const bad = { ...config(), verifier: { ...config().verifier, model: DETECTOR.model } }
    await expect(verifyFindings({ findings: [finding()], config: bad, runner })).rejects.toThrow(VerifierConfigError)
    expect(calls).toHaveLength(0)
  })

  test("attaches repro evidence and passes it to the verifier", async () => {
    const { calls, runner } = recordingRunner({
      verdict: "confirmed",
      evidence: ["the cited line is reachable"],
      reason: "repro exits non-zero",
    })
    const report = await verifyFindings({
      findings: [finding({ repro: "bun scripts/quality-ratchet.ts" })],
      config: config(),
      runner,
      repro: fakeRepro(reproResult()),
    })
    expect(calls[0]!.repro?.status).toBe("completed")
    expect(calls[0]!.readOnly).toBe(true)
    expect(report.confirmed).toHaveLength(1)
    expect(renderVerificationText(report)).toContain("repro:")
  })

  test("a repro that writes to the tree rejects the finding without asking the verifier", async () => {
    const { calls, runner } = recordingRunner({ verdict: "confirmed", evidence: ["looks real"] })
    const report = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner,
      repro: fakeRepro(reproResult("write-violation")),
    })
    expect(calls).toHaveLength(0)
    expect(report.confirmed).toEqual([])
    expect(report.rejected[0]!.verdict.reason).toContain("read-only")
    expect(report.rejected[0]!.verdict.repro?.status).toBe("write-violation")
  })

  test("a timed-out repro does not become confirmation by itself", async () => {
    const { runner } = recordingRunner({ verdict: "confirmed", evidence: [] })
    const report = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner,
      repro: fakeRepro(reproResult("timed-out")),
    })
    expect(report.confirmed).toEqual([])
    expect(report.rejected[0]!.verdict.repro?.timedOut).toBe(true)
    expect(report.rejected[0]!.verdict.reason).toContain("timed out")
  })
})

describe("manual attestation (spot-check without automated repro)", () => {
  const file = {
    verifier: { agent: "reviewer", model: "moonshotai/kimi-k3" },
    detector: DETECTOR,
    attestations: [
      {
        findingId: finding().id,
        verdict: "confirmed" as const,
        evidence: ["manually reproduced by running the script and reading the output"],
        reason: "spot-checked by a human",
        witness: "nikita",
        at: "2026-11-06T20:00:00.000Z",
      },
    ],
  }

  test("parses and records the witness and timestamp", () => {
    const parsed = parseAttestationFile(JSON.stringify(file))
    expect(parsed.verifier).toEqual(file.verifier)
    expect(parsed.detector).toEqual(DETECTOR)
    expect(parsed.attestations[0]!.witness).toBe("nikita")
  })

  test("the attestation may omit the verifier model so audit.verify.model applies", () => {
    const parsed = parseAttestationFile(
      JSON.stringify({ verifier: { agent: "reviewer" }, detector: DETECTOR, attestations: [] }),
    )
    expect(parsed.verifier).toEqual({ agent: "reviewer" })
  })

  test("a manual confirmation carries the attestation into the verdict", async () => {
    const parsed = parseAttestationFile(JSON.stringify(file))
    const report = await verifyFindings({
      findings: [finding()],
      config: config(),
      runner: createAttestationRunner(parsed.attestations),
    })
    expect(report.confirmed).toHaveLength(1)
    expect(report.rejected).toEqual([])
  })

  test("a rejected attestation needs a reason and a confirmed one needs evidence", () => {
    const base = { findingId: finding().id, evidence: ["x"], witness: "nikita", at: "2026-11-06T20:00:00.000Z" }
    expect(() => parseAttestationFile(JSON.stringify([{ ...base, verdict: "rejected" }]))).toThrow(/needs a reason/)
    expect(() =>
      parseAttestationFile(JSON.stringify([{ ...base, verdict: "confirmed", evidence: [] }])),
    ).toThrow(/evidence/)
  })

  test("duplicate attestations and bad timestamps are refused", () => {
    const base = {
      findingId: finding().id,
      verdict: "confirmed",
      evidence: ["x"],
      witness: "nikita",
      at: "2026-11-06T20:00:00.000Z",
    }
    expect(() => parseAttestationFile(JSON.stringify([base, base]))).toThrow(/duplicate/)
    expect(() => parseAttestationFile(JSON.stringify([{ ...base, at: "not-a-date" }]))).toThrow(/ISO timestamp/)
    expect(() => parseAttestationFile(JSON.stringify([{ ...base, extra: true }]))).toThrow(/unknown field/)
  })

  test("the runner reports a missing attestation instead of inventing a verdict", async () => {
    const runner = createAttestationRunner([])
    await expect(runner.verify({ finding: finding(), verifier: config().verifier, readOnly: true })).rejects.toThrow(
      /no attestation/,
    )
  })
})

describe("toVerificationJson", () => {
  test("keeps rejected findings in their own array with the reason", async () => {
    const real = finding({ symbol: "real" })
    const fake = finding({ symbol: "fake", message: "fabricated" })
    const { runner } = recordingRunner((request) =>
      request.finding.id === real.id
        ? { verdict: "confirmed", evidence: ["proved"] }
        : { verdict: "rejected", evidence: ["absent"], reason: "fabricated" },
    )
    const report = await verifyFindings({
      findings: [real, fake],
      config: config(),
      runner,
      repro: fakeRepro(reproResult()),
    })
    const json = toVerificationJson(report) as {
      confirmed: Array<{ id: string }>
      rejected: Array<{ finding: { id: string }; verdict: { reason: string } }>
      precision: number
    }
    expect(json.confirmed.map((item) => item.id)).toEqual([real.id])
    expect(json.rejected).toHaveLength(1)
    expect(json.rejected[0]!.verdict.reason).toBe("fabricated")
    expect(json.precision).toBe(0.5)
  })
})
