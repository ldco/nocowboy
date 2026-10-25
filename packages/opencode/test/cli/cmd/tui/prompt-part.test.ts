import { describe, expect, test } from "bun:test"
import type { PromptInfo } from "../../../../src/cli/cmd/tui/component/prompt/history"
import { assign, sendFailureMessage, strip } from "../../../../src/cli/cmd/tui/component/prompt/part"

describe("prompt part", () => {
  test("strip removes persisted ids from reused file parts", () => {
    const part = {
      id: "prt_old",
      sessionID: "ses_old",
      messageID: "msg_old",
      type: "file" as const,
      mime: "image/png",
      filename: "tiny.png",
      url: "data:image/png;base64,abc",
    }

    expect(strip(part)).toEqual({
      type: "file",
      mime: "image/png",
      filename: "tiny.png",
      url: "data:image/png;base64,abc",
    })
  })

  test("assign overwrites stale runtime ids", () => {
    const part = {
      id: "prt_old",
      sessionID: "ses_old",
      messageID: "msg_old",
      type: "file" as const,
      mime: "image/png",
      filename: "tiny.png",
      url: "data:image/png;base64,abc",
    } as PromptInfo["parts"][number]

    const next = assign(part)

    expect(next.id).not.toBe("prt_old")
    expect(next.id.startsWith("prt_")).toBe(true)
    expect(next).toMatchObject({
      type: "file",
      mime: "image/png",
      filename: "tiny.png",
      url: "data:image/png;base64,abc",
    })
  })
})

describe("sendFailureMessage", () => {
  test("explains a rejected image instead of showing an empty 400", () => {
    const message = sendFailureMessage({
      status: 400,
      parts: [{ type: "file", mime: "image/png" }],
    })
    expect(message).toContain("Image attachment rejected")
  })

  test("explains a rejected PDF", () => {
    const message = sendFailureMessage({
      status: 400,
      parts: [{ type: "file", mime: "application/pdf" }],
    })
    expect(message).toContain("PDF attachment rejected")
  })

  test("falls back to the status for text-only prompts", () => {
    expect(sendFailureMessage({ status: 400, parts: [{ type: "text" }] })).toBe(
      "The server rejected this prompt (HTTP 400).",
    )
    expect(sendFailureMessage({ status: 500 })).toBe("Sending the prompt failed (HTTP 500).")
  })

  test("reports a network failure with no response", () => {
    expect(sendFailureMessage({ parts: [] })).toBe("Sending the prompt failed: no response from the server.")
  })
})
