import { describe, expect, it } from "bun:test"
import { hasRunnableVerify, runnableVerifyCount } from "@/nocowboy/roadmap/verify"

describe("roadmap proof gate", () => {
  it("requires at least one runnable verify directive", () => {
    expect(hasRunnableVerify(undefined)).toBe(false)
    expect(hasRunnableVerify({})).toBe(false)
    expect(hasRunnableVerify({ verify: [] })).toBe(false)
    expect(hasRunnableVerify({ verify: [{}] })).toBe(false)
    expect(hasRunnableVerify({ verify: [{ type: "mystery" }] })).toBe(false)
    expect(hasRunnableVerify({ verify: [{ type: "file", path: "./docs/features/x.md" }] })).toBe(true)
    expect(hasRunnableVerify({ verify: [{ type: "cmd", command: "bun test" }] })).toBe(true)
    // Legacy/story schema: a plain command string is a runnable proof.
    expect(hasRunnableVerify({ verify: ["bun test"] })).toBe(true)
    expect(hasRunnableVerify({ verify: ["   "] })).toBe(false)
    expect(runnableVerifyCount({ verify: [{ type: "file" }, { type: "grep" }, "true"] })).toBe(3)
  })
})
