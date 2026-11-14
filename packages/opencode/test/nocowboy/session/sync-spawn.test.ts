import { describe, expect, it } from "bun:test"
import { scanUnsafeSource } from "@/nocowboy/audit/rules/unsafe"

const RULE = "quality-ratchet/sync-child-unbounded"

/** Findings the rule emits for a source string. */
function hits(source: string): { message: string }[] {
  return scanUnsafeSource("packages/opencode/src/probe.ts", source)
    .filter((finding) => finding.ruleId === RULE)
    .map((finding) => ({ message: finding.message }))
}

describe("sync-spawn-unbounded rule (ADR-027)", () => {
  it("flags spawnSync with no options", () => {
    const found = hits(`export function f() { return Bun.spawnSync(["git", "status"], { cwd: "/tmp" }) }\n`)
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("timeout")
    expect(found[0]?.message).toContain("killSignal")
  })

  it("flags a timeout without killSignal (SIGTERM alone is not a bound)", () => {
    const found = hits(`export function f() { return Bun.spawnSync(["git"], { timeout: 5000 }) }\n`)
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("killSignal")
  })

  it("flags the object form without the options", () => {
    expect(hits(`export function f() { return Bun.spawnSync({ cmd: ["git"] }) }\n`)).toHaveLength(1)
  })

  it("accepts the array form with timeout + killSignal", () => {
    const source = `export function f() { return Bun.spawnSync(["git"], { timeout: 5000, killSignal: "SIGKILL" }) }\n`
    expect(hits(source)).toHaveLength(0)
  })

  it("accepts the object form with timeout + killSignal", () => {
    const source = `export function f() { return Bun.spawnSync({ cmd: ["git"], timeout: 5000, killSignal: "SIGKILL" }) }\n`
    expect(hits(source)).toHaveLength(0)
  })

  it("accepts node:child_process spawnSync with timeout + killSignal", () => {
    const source = `import { spawnSync } from "node:child_process"\nexport function f() { return spawnSync("git", ["status"], { timeout: 5000, killSignal: "SIGKILL" }) }\n`
    expect(hits(source)).toHaveLength(0)
  })
})

describe("sync-child-unbounded covers the exec family too (ADR-027)", () => {
  it("flags execSync with a timeout but no killSignal", () => {
    const found = hits(`import { execSync } from "node:child_process"\nexport function f() { return execSync("git status", { timeout: 5000 }) }\n`)
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("killSignal")
  })

  it("accepts execSync with timeout + killSignal", () => {
    const source = `import { execSync } from "node:child_process"\nexport function f() { return execSync("git status", { timeout: 5000, killSignal: "SIGKILL" }) }\n`
    expect(hits(source)).toHaveLength(0)
  })

  it("flags execFileSync with no options", () => {
    const found = hits(`import { execFileSync } from "node:child_process"\nexport function f() { return execFileSync("/bin/bash", ["-c", "x"], { timeout: 5000 }) }\n`)
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain("killSignal")
  })

  it("accepts execFileSync with timeout + killSignal", () => {
    const source = `import { execFileSync } from "node:child_process"\nexport function f() { return execFileSync("/bin/bash", ["-c", "x"], { timeout: 5000, killSignal: "SIGKILL" }) }\n`
    expect(hits(source)).toHaveLength(0)
  })
})

describe("killSignal kills a child that ignores SIGTERM (ADR-027 runtime contract)", () => {
  // Without this guarantee the `timeout` is decorative: a child that traps
  // SIGTERM runs to completion and the event loop stays blocked the whole time.
  it("returns promptly and reports SIGKILL", () => {
    const startedAt = Date.now()
    const result = Bun.spawnSync(["bash", "-c", "trap '' TERM; sleep 5"], {
      timeout: 400,
      killSignal: "SIGKILL",
      stdout: "pipe",
      stderr: "pipe",
    })
    const elapsed = Date.now() - startedAt
    expect(elapsed).toBeLessThan(3_000)
    expect(result.signalCode).toBe("SIGKILL")
  })
})
