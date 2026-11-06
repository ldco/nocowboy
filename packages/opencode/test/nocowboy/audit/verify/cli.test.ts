import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runVerify } from "../../../../src/cli/cmd/audit"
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
    expect(await runVerify({ input, attestations, repro: false }, textSink.io)).toBe(0)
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
    expect(await runVerify({ input, attestations, repro: false, json: true }, jsonSink.io)).toBe(0)
    const payload = JSON.parse(jsonSink.out.join("")) as { confirmed: unknown[]; unverified: unknown[]; precision: null }
    expect(payload.confirmed).toEqual([])
    expect(payload.unverified).toHaveLength(1)
    expect(payload.precision).toBeNull()
  })

  test("requires attestations and rejects malformed ones with a diagnostic", async () => {
    const input = writeJson([finding()])
    const missing = sink()
    expect(await runVerify({ input, repro: false }, missing.io)).toBe(1)
    expect(missing.err.join("")).toContain("--attestations")

    const bad = writeJson({ attestations: [{ findingId: finding().id }] })
    const malformed = sink()
    expect(await runVerify({ input, attestations: bad, repro: false }, malformed.io)).toBe(1)
    expect(malformed.err.join("")).toContain("verdict")

    const noIdentities = writeJson({ attestations: [] })
    const unidentified = sink()
    expect(await runVerify({ input, attestations: noIdentities, repro: false }, unidentified.io)).toBe(1)
    expect(unidentified.err.join("")).toContain("verifier and detector identities")
  })
})
