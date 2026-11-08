import { describe, expect, test } from "bun:test"
import {
  parseDetectorIdentity,
  parseDetectorIdentityObject,
  parseFindingsPayload,
} from "../../../../src/nocowboy/audit/verify/loader"
import { VerificationError } from "../../../../src/nocowboy/audit/verify/verifier"
import { finding } from "../fixtures"

const DETECTOR = { agent: "audit-semantic", model: "deepseek/deepseek-v4-flash" }

describe("parseFindingsPayload", () => {
  test("reads plain arrays and declares no detector", () => {
    const payload = parseFindingsPayload(JSON.stringify([finding()]))
    expect(payload.findings).toHaveLength(1)
    expect(payload.detector).toBeUndefined()
  })

  test("reads the detector identity from the envelope", () => {
    const payload = parseFindingsPayload(JSON.stringify({ detector: DETECTOR, findings: [finding()] }))
    expect(payload.findings).toHaveLength(1)
    expect(payload.detector).toEqual(DETECTOR)
  })

  test("validates the findings with the shared contract", () => {
    expect(() => parseFindingsPayload(JSON.stringify([{ id: "af_nothex" }]))).toThrow(/invalid audit finding/)
  })

  test("rejects malformed JSON and malformed detector identities", () => {
    expect(() => parseFindingsPayload("{")).toThrow(VerificationError)
    expect(() => parseFindingsPayload(JSON.stringify({ detector: { agent: "x" }, findings: [] }))).toThrow(
      /model/,
    )
    expect(() => parseFindingsPayload(JSON.stringify({ detector: "audit-semantic", findings: [] }))).toThrow(
      /detector identity/,
    )
  })
})

describe("detector identity parsing", () => {
  test("parses <agent>:<provider/model>", () => {
    expect(parseDetectorIdentity("audit-semantic:deepseek/deepseek-v4-flash")).toEqual(DETECTOR)
    expect(parseDetectorIdentity(" worker : acme/model ")).toEqual({ agent: "worker", model: "acme/model" })
  })

  test("refuses a missing agent or model", () => {
    expect(() => parseDetectorIdentity("reviewer")).toThrow(/agent.*provider\/model/)
    expect(() => parseDetectorIdentity(":acme/model")).toThrow(/agent.*provider\/model/)
    expect(() => parseDetectorIdentity("reviewer:")).toThrow(/agent.*provider\/model/)
  })

  test("validates the object form at the trust boundary", () => {
    expect(parseDetectorIdentityObject(DETECTOR)).toEqual(DETECTOR)
    expect(() => parseDetectorIdentityObject({ agent: "", model: "x" })).toThrow(/agent/)
  })
})
