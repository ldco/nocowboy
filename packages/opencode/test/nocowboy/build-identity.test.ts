import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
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

describe("BuildIdentity.order", () => {
  test("orders release builds by version, then by embedded build time", () => {
    expect(BuildIdentity.order("1.26.6+aaa1111.2026-11-08T18:57:00.000Z", "1.27.1+bbb2222.2026-11-09T03:21:00.000Z")).toBe(
      "older",
    )
    expect(BuildIdentity.order("1.27.1+bbb2222.2026-11-09T03:21:00.000Z", "1.26.6+aaa1111.2026-11-08T18:57:00.000Z")).toBe(
      "newer",
    )
    expect(BuildIdentity.order("1.27.1+aaa1111.2026-11-08T18:57:00.000Z", "1.27.1+bbb2222.2026-11-09T03:21:00.000Z")).toBe(
      "older",
    )
    expect(BuildIdentity.order("1.27.1+aaa1111.2026-11-09T03:21:00.000Z", "1.27.1+baa1111.2026-11-08T18:57:00.000Z")).toBe(
      "newer",
    )
    expect(BuildIdentity.order("1.27.1+aaa1111.2026-11-09T03:21:00.000Z", "1.27.1+aaa1111.2026-11-09T03:21:00.000Z")).toBe(
      "same",
    )
  })

  test("orders source builds by commit ancestry, and refuses to guess otherwise", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "build-order-"))
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
      execFileSync("git", ["init", "-q", "-b", "main", root])
      git("config", "user.email", "test@example.com")
      git("config", "user.name", "Test")
      fs.writeFileSync(path.join(root, "a"), "1\n")
      git("add", "-A")
      git("commit", "-qm", "one")
      const first = git("rev-parse", "--short", "HEAD")
      fs.writeFileSync(path.join(root, "a"), "2\n")
      git("commit", "-qam", "two")
      const second = git("rev-parse", "--short", "HEAD")

      expect(BuildIdentity.order(`source:1.27.1:${first}`, `source:1.27.1:${second}`, root)).toBe("older")
      expect(BuildIdentity.order(`source:1.27.1:${second}`, `source:1.27.1:${first}`, root)).toBe("newer")
      // Same commit, different recorded version: the version decides.
      expect(BuildIdentity.order(`source:1.26.6:${second}`, `source:1.27.1:${second}`, root)).toBe("older")
      // A commit this checkout does not contain, and a release/source pair of
      // the same version: unknown, never a guessed direction.
      expect(BuildIdentity.order("source:1.27.1:aaaaaaa", `source:1.27.1:${second}`, root)).toBe("unknown")
      expect(BuildIdentity.order("1.27.1+aaaaaaa.2026-11-09T03:21:00.000Z", `source:1.27.1:${second}`, root)).toBe(
        "unknown",
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an unorderable id is never a direction", () => {
    expect(BuildIdentity.order(undefined, "1.27.1+aaa.2026-11-09T03:21:00.000Z")).toBe("unknown")
    expect(BuildIdentity.order("custom-build", "1.27.1+aaa.2026-11-09T03:21:00.000Z")).toBe("unknown")
    expect(BuildIdentity.order("1.27.1+aaa.2026-11-09T03:21:00.000Z", "custom-build")).toBe("unknown")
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
