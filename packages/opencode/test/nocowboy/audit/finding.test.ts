import { describe, expect, test } from "bun:test"
import {
  AUDIT_FINDING_FIELDS,
  AUDIT_FINDING_OPTIONAL_FIELDS,
  FINDING_JSON_SCHEMA,
  createFinding,
  dedupeFindings,
  isAuditFinding,
  parseFindings,
  stableFindingId,
} from "../../../src/nocowboy/audit/finding"
import { validateJsonSchema } from "./schema-validator"
import { finding } from "./fixtures"

describe("AuditFinding JSON schema", () => {
  test("validates a real finding", () => {
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, finding())).toEqual([])
  })

  test("rejects a finding without language or with an unknown field", () => {
    const sample = finding() as unknown as Record<string, unknown>
    const { language: _language, ...withoutLanguage } = sample
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, withoutLanguage).some((error) => error.includes("language"))).toBe(true)
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, { ...sample, extra: true }).some((error) => error.includes("extra"))).toBe(true)
  })

  test("rejects an id that is not the stable hash format", () => {
    const sample = { ...finding(), id: "not-a-finding-id" }
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, sample).some((error) => error.includes("pattern"))).toBe(true)
  })

  test("the schema property names are exactly the contract fields", () => {
    expect(Object.keys(FINDING_JSON_SCHEMA.properties)).toEqual([
      ...AUDIT_FINDING_FIELDS,
      ...AUDIT_FINDING_OPTIONAL_FIELDS,
    ])
    expect(FINDING_JSON_SCHEMA.required).toEqual([...AUDIT_FINDING_FIELDS])
  })
})

describe("stable finding id", () => {
  test("is reproducible across runs for the same language+ruleId+path+symbol", () => {
    const first = stableFindingId({ language: "typescript", ruleId: "r", path: "src/a.ts", symbol: "a" })
    const second = stableFindingId({ language: "typescript", ruleId: "r", path: "src/a.ts", symbol: "a" })
    expect(first).toBe(second)
    expect(first).toMatch(/^af_[0-9a-f]{32}$/)
  })

  test("does not change when the line or evidence changes", () => {
    const before = finding({ line: 3, evidence: ["first"] })
    const after = finding({ line: 300, evidence: ["second", "first"] })
    expect(after.id).toBe(before.id)
  })

  test("differs for different symbols, rules, paths and languages", () => {
    const base = finding()
    expect(finding({ symbol: "Other.method" }).id).not.toBe(base.id)
    expect(finding({ ruleId: "quality-ratchet/empty-catch-uncommented" }).id).not.toBe(base.id)
    expect(finding({ path: "packages/opencode/src/bar.ts" }).id).not.toBe(base.id)
    expect(finding({ language: "python" }).id).not.toBe(base.id)
  })

  test("different languages cannot collide even with identical rule, path and symbol", () => {
    const ts = stableFindingId({ language: "typescript", ruleId: "same", path: "src/a.ts", symbol: "f" })
    const py = stableFindingId({ language: "python", ruleId: "same", path: "src/a.ts", symbol: "f" })
    expect(ts).not.toBe(py)
  })

  test("normalizes path separators so the same file keeps one id", () => {
    const unix = stableFindingId({ language: "typescript", ruleId: "r", path: "src/a.ts", symbol: "f" })
    const windows = stableFindingId({ language: "typescript", ruleId: "r", path: "./src\\a.ts", symbol: "f" })
    expect(windows).toBe(unix)
  })
})

describe("dedupeFindings", () => {
  test("collapses one rule on one symbol into one finding with merged evidence", () => {
    const first = finding({ evidence: ["first proof"], confidence: "hypothesis", severity: "warning", line: 20 })
    const second = finding({ evidence: ["second proof", "first proof"], confidence: "confirmed", severity: "critical", line: 5 })
    const merged = dedupeFindings([first, second])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.id).toBe(first.id)
    expect(merged[0]!.evidence).toEqual(["first proof", "second proof"])
    expect(merged[0]!.confidence).toBe("confirmed")
    expect(merged[0]!.severity).toBe("critical")
    expect(merged[0]!.line).toBe(5)
  })

  test("keeps findings for different symbols and different rules", () => {
    const findings = [
      finding({ symbol: "a" }),
      finding({ symbol: "b" }),
      finding({ ruleId: "quality-ratchet/empty-catch-uncommented" }),
    ]
    expect(dedupeFindings(findings)).toHaveLength(3)
  })
})

describe("createFinding validation", () => {
  test("defaults an empty language to unknown instead of dropping the finding", () => {
    expect(finding({ language: "  " }).language).toBe("unknown")
  })

  test("rejects missing evidence, ruleId, path and message", () => {
    expect(() => finding({ evidence: [] })).toThrow("evidence")
    expect(() => finding({ ruleId: " " })).toThrow("ruleId")
    expect(() => finding({ path: " " })).toThrow("path")
    expect(() => finding({ message: " " })).toThrow("message")
  })

  test("every finding carries language", () => {
    expect(finding().language).toBe("typescript")
    expect(isAuditFinding(finding())).toBe(true)
    expect(isAuditFinding({ ...finding(), language: undefined })).toBe(false)
  })
})

describe("parseFindings", () => {
  test("accepts an array and a findings wrapper", () => {
    const sample = finding()
    expect(parseFindings(JSON.stringify([sample]))).toEqual([sample])
    expect(parseFindings(JSON.stringify({ findings: [sample] }))).toEqual([sample])
  })

  test("rejects malformed payloads at the trust boundary", () => {
    expect(() => parseFindings("{")).toThrow("invalid findings JSON")
    expect(() => parseFindings("{}")).toThrow("expected a JSON array")
    expect(() => parseFindings('[{"id":"x"}]')).toThrow("index 0")
  })
})

describe("measured value", () => {
  test("a magnitude survives the contract and never changes the id", () => {
    const base = finding()
    const withValue = createFinding({ ...base, value: 250 })
    expect(withValue.value).toBe(250)
    expect(withValue.id).toBe(stableFindingId(base))
    expect(isAuditFinding(withValue)).toBe(true)
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, withValue)).toEqual([])
  })

  test("a negative or fractional magnitude is refused", () => {
    expect(() => createFinding({ ...finding(), value: -1 })).toThrow("non-negative integer")
    expect(() => createFinding({ ...finding(), value: 1.5 })).toThrow("non-negative integer")
  })

  test("the schema rejects a negative magnitude entering from outside", () => {
    const invalid = { ...finding(), value: -1 }
    expect(validateJsonSchema(FINDING_JSON_SCHEMA, invalid).some((error) => error.includes("value"))).toBe(true)
  })
})
