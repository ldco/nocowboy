import { afterEach, describe, expect, test } from "bun:test"
import { resolveBuildId, resolveBuildVersion } from "../../script/nocowboy/build-version"
import { BuildIdentity, executableChanged } from "@/nocowboy/build-identity"

const saved = {
  id: process.env.NOCOWBOY_BUILD_ID,
  time: process.env.NOCOWBOY_BUILD_TIME,
}

afterEach(() => {
  if (saved.id === undefined) delete process.env.NOCOWBOY_BUILD_ID
  else process.env.NOCOWBOY_BUILD_ID = saved.id
  if (saved.time === undefined) delete process.env.NOCOWBOY_BUILD_TIME
  else process.env.NOCOWBOY_BUILD_TIME = saved.time
})

describe("resolveBuildId", () => {
  test("embeds version, git commit and build time", () => {
    expect(resolveBuildId({ version: "1.11.2", sha: "abc1234", timestamp: "2026-11-04T06:32:01.000Z" })).toBe(
      "1.11.2+abc1234.2026-11-04T06:32:01.000Z",
    )
  })

  test("never returns the bare version (that is what caused the skew)", () => {
    const id = resolveBuildId({ version: "1.11.2", timestamp: "2026-11-04T06:32:01.000Z" })
    expect(id).toContain("+unknown.")
    expect(id).not.toBe("1.11.2")
  })

  test("refuses to build an id without a version", () => {
    expect(() => resolveBuildId({ version: "" })).toThrow(/version/)
    expect(() => resolveBuildVersion(undefined)).toThrow(/missing a version/)
  })
})

describe("BuildIdentity", () => {
  test("is always more than the version string", () => {
    expect(BuildIdentity.id()).not.toBe("1.11.2")
    expect(BuildIdentity.id().startsWith("source:") || BuildIdentity.id().includes("+")).toBe(true)
    expect(BuildIdentity.label().length).toBeLessThanOrEqual(80)
  })

  test("reports a build mismatch and names both sides", () => {
    const result = BuildIdentity.mismatch({ buildId: "server-b" }, "client-a")
    expect(result.mismatch).toBe(true)
    expect(result.reason).toContain("client-a")
    expect(result.reason).toContain("server-b")
    expect(BuildIdentity.mismatch({ buildId: "same" }, "same").mismatch).toBe(false)
  })

  test("an old server without a build id is not silently trusted", () => {
    const result = BuildIdentity.mismatch({}, "client-a")
    expect(result.mismatch).toBe(true)
    expect(result.reason).toContain("build id")
  })

  test("executableChanged detects an in-place replacement", () => {
    const before = { dev: 1, ino: 10, size: 100, mtimeMs: 1000 }
    expect(executableChanged(before, { ...before })).toBe(false)
    expect(executableChanged(before, { ...before, ino: 11 })).toBe(true)
    expect(executableChanged(before, { ...before, mtimeMs: 2000 })).toBe(true)
    expect(executableChanged(before, undefined)).toBe(true)
  })

  test("health exposes the handshake fields", () => {
    const health = BuildIdentity.health()
    expect(health.healthy).toBe(true)
    expect(health.buildId).toBe(BuildIdentity.id())
    expect(health.buildTime).toBe(BuildIdentity.timestamp())
    expect(typeof health.executableReplaced).toBe("boolean")
  })
})
