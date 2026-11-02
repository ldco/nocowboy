import { beforeEach, describe, expect, test } from "bun:test"
import {
  MAX_MALFORMED_CORRECTIONS,
  _resetAllCorrections,
  buildCorrection,
  classifyMalformedToolCall,
  correctionPrompt,
  nextCorrection,
  resetCorrections,
} from "../../src/session/toolcall-recovery"
import {
  MalformedToolCallError,
  malformedToolCallData,
  type MalformedToolCall,
} from "../../src/session/malformed-toolcall"
import { SessionRetry } from "../../src/session/retry"
import { MessageID, SessionID } from "../../src/session/schema"

const sessionID = SessionID.make("ses_test")

function signals(overrides: Record<string, number> = {}) {
  return { starts: 1, calls: 1, invalidCalls: 0, failedCalls: 0, results: 1, denied: 0, ...overrides }
}

function malformed(overrides: Partial<MalformedToolCall> = {}): MalformedToolCall {
  return { reason: "empty-tool-calls", detail: "no call in the stream", ...overrides }
}

beforeEach(() => _resetAllCorrections())

describe("malformed tool-call classification", () => {
  test("a healthy step is not malformed", () => {
    expect(classifyMalformedToolCall({ finish: "tool-calls", signals: signals(), hasValidCall: false })).toBeUndefined()
    expect(classifyMalformedToolCall({ finish: "stop", signals: signals({ starts: 0, calls: 0 }), hasValidCall: false })).toBeUndefined()
  })

  test("tool-calls finish with no calls is the silent-drop case", () => {
    const result = classifyMalformedToolCall({
      finish: "tool-calls",
      signals: signals({ starts: 0, calls: 0, results: 0 }),
      hasValidCall: false,
    })
    expect(result?.reason).toBe("empty-tool-calls")
  })

  test("a started input that never parsed is malformed", () => {
    const result = classifyMalformedToolCall({
      finish: "stop",
      signals: signals({ starts: 2, calls: 1, results: 0 }),
      hasValidCall: false,
    })
    expect(result?.reason).toBe("unparsed-stream")
  })

  test("all calls invalid is malformed; one valid call clears it", () => {
    const invalid = classifyMalformedToolCall({
      finish: "tool-calls",
      signals: signals({ calls: 1, invalidCalls: 1, results: 0 }),
      hasValidCall: false,
    })
    expect(invalid?.reason).toBe("invalid-arguments")
    expect(
      classifyMalformedToolCall({
        finish: "tool-calls",
        signals: signals({ calls: 1, invalidCalls: 1, results: 0 }),
        hasValidCall: true,
      }),
    ).toBeUndefined()
  })
})

describe("correction prompt and message", () => {
  test("names the required format and the attempt budget", () => {
    const text = correctionPrompt({ malformed: malformed({ tool: "read" }), attempt: 1, max: 2 })
    expect(text).toContain('tool "read"')
    expect(text).toContain("native tool-calls channel")
    expect(text).toContain("Correction 1/2")
  })

  test("builds a synthetic user message that carries the previous route", () => {
    const { info, part } = buildCorrection({
      sessionID,
      malformed: malformed(),
      attempt: 1,
      previous: { agent: "code", model: { providerID: "moonshot", modelID: "kimi-k2" }, tools: { read: true } } as any,
      now: 1700000000000,
    })
    expect(info.role).toBe("user")
    expect(info.agent).toBe("code")
    expect(String(info.model.modelID)).toBe("kimi-k2")
    expect(part.type).toBe("text")
    expect(part.synthetic).toBe(true)
    expect(part.text).toContain("correct format")
  })
})

describe("correction budget", () => {
  test("allows exactly MAX corrections, then fails and resets on a healthy step", () => {
    expect(nextCorrection(sessionID).allowed).toBe(true)
    expect(nextCorrection(sessionID).allowed).toBe(true)
    const exhausted = nextCorrection(sessionID)
    expect(exhausted.allowed).toBe(false)
    expect(exhausted.attempt).toBe(MAX_MALFORMED_CORRECTIONS + 1)

    resetCorrections(sessionID)
    expect(nextCorrection(sessionID).allowed).toBe(true)
  })
})

describe("retry.ts exposes malformed tool calls as a retryable reason", () => {
  test("factory carries the reason, action and attempt count", () => {
    const retry = SessionRetry.malformedToolCall({
      malformed: malformed({ tool: "read" }),
      attempt: 2,
      max: 3,
      provider: "moonshot",
    })
    expect(retry.message).toContain("attempt 2/3")
    expect(retry.action?.reason).toBe(SessionRetry.MALFORMED_TOOL_CALL_REASON)
    expect(retry.action?.provider).toBe("moonshot")
  })

  test("retryable() recognises a serialized MalformedToolCallError", () => {
    const error = new MalformedToolCallError({
      reason: "content-tool-call",
      detail: "unterminated JSON tool call",
      raw: '{"name":"read"',
    })
    const serialized = { name: error.name, data: error.data }
    expect(malformedToolCallData(serialized)?.reason).toBe("content-tool-call")
    const retry = SessionRetry.retryable(serialized as any)
    expect(retry?.message).toContain("Malformed tool call")
    expect(retry?.action?.reason).toBe(SessionRetry.MALFORMED_TOOL_CALL_REASON)
  })

  test("retryable() ignores unrelated errors", () => {
    expect(SessionRetry.retryable({ name: "Unknown", data: { message: "boom" } } as any)).toBeUndefined()
  })

  test("legacy message IDs are unaffected by the correction path", () => {
    // Guard: buildCorrection must not consume the same ascending sequence twice.
    const a = buildCorrection({ sessionID, malformed: malformed(), attempt: 1, previous: { agent: "code" } as any })
    const b = buildCorrection({ sessionID, malformed: malformed(), attempt: 2, previous: { agent: "code" } as any })
    expect(a.info.id).not.toBe(b.info.id)
    expect(MessageID.make("msg_test").startsWith("msg_")).toBe(true)
  })
})
