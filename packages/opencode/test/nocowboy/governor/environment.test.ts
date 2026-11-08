// E2E environment isolation: every item gets its own ports, temp directory and
// database, a second lease for the same item reuses them, and cleanup removes
// the artifacts instead of leaking them into the next run.

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  acquireEnvironmentLease,
  cleanupEnvironment,
  cleanupEnvironmentForItem,
  environmentStats,
  isE2ECommand,
  releaseEnvironmentLease,
} from "../../../src/nocowboy/governor/environment"
import { resolveGovernorLimits, stableHash } from "../../../src/nocowboy/governor/limits"

const roots: string[] = []

afterEach(() => {
  cleanupEnvironmentForItem("alpha")
  cleanupEnvironmentForItem("beta")
  cleanupEnvironmentForItem("gamma")
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nocowboy-governor-env-"))
  roots.push(dir)
  return dir
}

function limits(root: string) {
  return {
    ...resolveGovernorLimits(),
    portRangeStart: 51_000 + (stableHash(root) % 1_000),
    portRangeSize: 50,
  }
}

describe("governor/environment", () => {
  it("gives two items disjoint ports, directories and databases", () => {
    const root = tempDir()
    const alpha = acquireEnvironmentLease({ root, item: "alpha", limits: limits(root) })
    const beta = acquireEnvironmentLease({ root, item: "beta", limits: limits(root) })

    expect(alpha.ports.filter((port) => beta.ports.includes(port))).toEqual([])
    expect(alpha.directory).not.toBe(beta.directory)
    expect(alpha.database).not.toBe(beta.database)
    expect(existsSync(alpha.directory)).toBe(true)
    expect(existsSync(beta.directory)).toBe(true)
    expect(alpha.env.PORT).toBe(String(alpha.ports[0]))
    expect(alpha.env.DATABASE_URL).toBe(`file:${alpha.database}`)
    expect(environmentStats().activeLeases).toBe(2)

    releaseEnvironmentLease(alpha)
    releaseEnvironmentLease(beta)
    expect(existsSync(alpha.directory)).toBe(false)
    expect(existsSync(beta.directory)).toBe(false)
  })

  it("reuses the same lease for the same item and cleans up at refcount zero", () => {
    const root = tempDir()
    const first = acquireEnvironmentLease({ root, item: "alpha", limits: limits(root) })
    const second = acquireEnvironmentLease({ root, item: "alpha", limits: limits(root) })
    expect(second.ports).toEqual(first.ports)
    expect(second.directory).toBe(first.directory)

    first.release()
    expect(existsSync(first.directory)).toBe(true)
    second.release()
    expect(existsSync(first.directory)).toBe(false)
    expect(environmentStats().activeLeases).toBe(0)
  })

  it("reclaims a stale port lock from a dead process", () => {
    const root = tempDir()
    const configured = { ...limits(root), portRangeSize: 1 }
    const port = configured.portRangeStart
    const lockDir = join(root, ".nocowboy", "governor", "ports")
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, `${port}.lock`), "999999999\n0\n", "utf-8")

    const lease = acquireEnvironmentLease({ root, item: "alpha", ports: 1, limits: configured })
    expect(lease.ports).toEqual([port])
    expect(existsSync(join(lockDir, `${port}.lock`))).toBe(true)
    cleanupEnvironment(root, "alpha")
    expect(existsSync(join(lockDir, `${port}.lock`))).toBe(false)
  })

  it("recognises browser/e2e commands", () => {
    expect(isE2ECommand("bunx playwright test")).toBe(true)
    expect(isE2ECommand("npm run test:e2e")).toBe(true)
    expect(isE2ECommand("bun test test/unit.test.ts")).toBe(false)
  })
})
