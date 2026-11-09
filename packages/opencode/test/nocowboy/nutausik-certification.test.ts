import { beforeEach, describe, expect, test } from "bun:test"
import { MemoryAdapter, gatesRunnable } from "@/nocowboy/memory-adapter"
import { Certification } from "@/nocowboy/certification"
import { memoryStatus } from "@/nocowboy/nutausik-client"

const TEST_URL = "http://certification.test/mcp"

function installFetch(handler: () => Promise<Response>) {
  globalThis.fetch = (async () => handler()) as unknown as typeof fetch
}

const ok = (text: string) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ text }] } }), { status: 200 })

async function observeUnavailable() {
  installFetch(async () => {
    throw new Error("ECONNREFUSED")
  })
  expect(await MemoryAdapter.probe(50)).toBe(false)
  expect(memoryStatus()).toBe("unavailable")
}

async function observeAvailable() {
  installFetch(async () => ok("alive"))
  expect(await MemoryAdapter.probe(50)).toBe(true)
  expect(memoryStatus()).toBe("available")
}

beforeEach(() => {
  MemoryAdapter.setEndpoint(TEST_URL)
})

describe("gatesRunnable", () => {
  test("only an unavailable endpoint means no gate could have run", () => {
    expect(gatesRunnable("available")).toBe(true)
    expect(gatesRunnable("degraded")).toBe(true)
    expect(gatesRunnable("unavailable")).toBe(false)
  })
})

describe("done certification when the endpoint is unavailable", () => {
  test("is blocked without an explicit manual ac_verified", async () => {
    await observeUnavailable()
    const decision = Certification.decide({ memoryStatus: memoryStatus(), acVerified: false, evidence: false })
    expect(decision.allowed).toBe(false)
    expect(decision.state).toBe("blocked")
    expect(decision.reason).toContain("No certification gate")
  })

  test("is blocked when ac_verified has no recorded evidence", async () => {
    await observeUnavailable()
    const decision = Certification.decide({ memoryStatus: memoryStatus(), acVerified: true, evidence: false })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toContain("recorded AC evidence")
  })

  test("is allowed as manual when ac_verified is backed by recorded evidence", async () => {
    await observeUnavailable()
    const decision = Certification.decide({ memoryStatus: memoryStatus(), acVerified: true, evidence: true })
    expect(decision.allowed).toBe(true)
    expect(decision.state).toBe("manual")
    expect(decision.reason).toContain("unchecked")
  })

  test("the prompt reports the status and forbids claiming a pass", async () => {
    await observeUnavailable()
    const block = Certification.promptBlock(memoryStatus())
    expect(block).toContain("NUTAUSIK memory: unavailable")
    expect(block).toContain("BLOCKED")
    expect(block).toContain("A gate that did not run is NOT a gate that passed.")
  })
})

describe("done certification when the endpoint is available", () => {
  test("is allowed with the gates state and leaves the prompt unchanged", async () => {
    await observeAvailable()
    const decision = Certification.decide({ memoryStatus: memoryStatus(), acVerified: false, evidence: false })
    expect(decision.allowed).toBe(true)
    expect(decision.state).toBe("gates")
    expect(Certification.promptBlock(memoryStatus())).toBe("")
  })
})

describe("done certification when the endpoint is degraded", () => {
  test("stays allowed (soft degradation) and is reported as degraded", () => {
    const decision = Certification.decide({ memoryStatus: "degraded", acVerified: false, evidence: false })
    expect(decision.allowed).toBe(true)
    expect(decision.state).toBe("degraded")
    expect(Certification.promptBlock("degraded")).toContain("NUTAUSIK memory: degraded")
  })
})

