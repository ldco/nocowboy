import { afterEach, describe, expect, test } from "bun:test"
import { ToolCancellation } from "@/nocowboy/session/tool-cancellation"

describe("ToolCancellation", () => {
  afterEach(() => ToolCancellation.reset())

  test("abort fires the signal of every tool in flight for one session", () => {
    let first = false
    let second = false
    const a = ToolCancellation.register("ses_a")
    const b = ToolCancellation.register("ses_a")
    a.signal.addEventListener("abort", () => (first = true), { once: true })
    b.signal.addEventListener("abort", () => (second = true), { once: true })

    expect(ToolCancellation.count("ses_a")).toBe(2)
    ToolCancellation.abort("ses_a")

    expect(first).toBe(true)
    expect(second).toBe(true)
    // Aborting is not settling: the entries stay until each tool releases, so
    // the processor can tell an in-flight finalization from an orphan.
    expect(ToolCancellation.count("ses_a")).toBe(2)
    a.release()
    b.release()
    expect(ToolCancellation.count("ses_a")).toBe(0)
  })

  test("abort does not touch another session's tools", () => {
    const a = ToolCancellation.register("ses_a")
    const b = ToolCancellation.register("ses_b")

    ToolCancellation.abort("ses_a")

    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(false)
    expect(ToolCancellation.count("ses_b")).toBe(1)
    b.release()
  })

  test("release removes only its own entry and is idempotent", () => {
    const a = ToolCancellation.register("ses_a")
    const b = ToolCancellation.register("ses_a")

    a.release()
    a.release()
    expect(ToolCancellation.count("ses_a")).toBe(1)
    expect(b.signal.aborted).toBe(false)

    b.release()
    expect(ToolCancellation.count("ses_a")).toBe(0)
  })

  test("abort is a no-op when nothing is in flight", () => {
    expect(() => ToolCancellation.abort("ses_none")).not.toThrow()
  })
})
