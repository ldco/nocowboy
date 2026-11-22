// ADR-031 D3: not every failing directive is the item's code. PM4 re-opened an
// item whose evidence was "old system-seed rows are missing — run pnpm run
// db:seed", and escalated another for "IndexedDB open failed" inside a vitest
// worker. Both are machine state; a machine ladder cannot change either, and
// re-opening the item spends the two days again.

import { describe, expect, it } from "bun:test"
import {
  FLAKE_MARKER,
  isEnvironmentCause,
  isHumanCause,
} from "../../../src/nocowboy/roadmap/failure-causes"
import { classifyBlockKind, classifyFailure, planRemediation } from "../../../src/nocowboy/roadmap/remediation"

const seeded =
  "old system-seed rows are missing from the translations table — run pnpm run db:seed to populate it"
const indexeddb = "Error: IndexedDB open failed: SecurityError inside vitest worker"

describe("isEnvironmentCause", () => {
  it("recognizes the measured PM4 evidence", () => {
    expect(isEnvironmentCause(seeded)).toBe(true)
    expect(isEnvironmentCause(indexeddb)).toBe(true)
  })

  it("recognizes machine state a worker cannot fix by editing the item", () => {
    expect(isEnvironmentCause("Error: listen EADDRINUSE: address already in use :::3000")).toBe(true)
    expect(isEnvironmentCause("connect ECONNREFUSED 127.0.0.1:5432")).toBe(true)
    expect(isEnvironmentCause("ENOSPC: no space left on device")).toBe(true)
    expect(isEnvironmentCause("Cannot connect to the Docker daemon")).toBe(true)
  })

  it("does not claim a normal test failure", () => {
    expect(isEnvironmentCause("AssertionError: expected 1 to be 2")).toBe(false)
    expect(isEnvironmentCause("")).toBe(false)
  })
})

describe("isHumanCause", () => {
  it("recognizes a human-held resource or decision", () => {
    expect(isHumanCause("npm publish failed: 403 Forbidden")).toBe(true)
    expect(isHumanCause("missing NPM_TOKEN credential")).toBe(true)
    expect(isHumanCause("awaiting approval from the product owner")).toBe(true)
  })

  it("does not claim machine state", () => {
    expect(isHumanCause(indexeddb)).toBe(false)
  })
})

describe("classifyFailure", () => {
  it("classifies a project gate failing on machine state as environment, not unknown", () => {
    expect(classifyFailure({ type: "cmd", target: "pnpm run check:all", detail: seeded })).toBe("environment")
  })

  it("classifies a second failure on the same tree as a flake before anything else", () => {
    const detail = `${indexeddb}\n${FLAKE_MARKER} and the code did not change`
    expect(classifyFailure({ type: "cmd", target: "pnpm run check:all", detail })).toBe("flake")
  })

  it("still reads ordinary code evidence as code", () => {
    expect(classifyFailure({ type: "cmd", target: "bun run typecheck", detail: "error TS2322: bad type" })).toBe(
      "type-error",
    )
    expect(classifyFailure({ type: "cmd", target: "bun test a", detail: "1 failing tests" })).toBe("test-failure")
  })
})

describe("planRemediation on machine state", () => {
  it("treats environment evidence as a human block with no machine ladder", () => {
    const plan = planRemediation({
      feature: { title: "seed the system rows" },
      failed: [{ type: "cmd", target: "pnpm run check:all", detail: seeded }],
      reason: `merged feature "ds-24" failed its verify directive: pnpm run check:all`,
    })

    expect(plan.failed[0]?.kind).toBe("environment")
    expect(plan.kind).toBe("human")
    expect(plan.agents).toEqual([])
  })

  it("keeps a machine ladder for a real test failure", () => {
    const plan = planRemediation({
      feature: { title: "fix a test" },
      failed: [{ type: "cmd", target: "bun test a", detail: "AssertionError: expected 1 to be 2" }],
      reason: "the item's own test failed",
    })

    expect(plan.kind).toBe("machine")
    expect(plan.agents).toContain("worker")
    expect(plan.agents.at(-1)).toBe("reviewer")
  })

  it("classifies a repo-wide reason with no directive evidence as machine", () => {
    expect(classifyBlockKind({ failed: [], reason: "the audit was interrupted" })).toBe("machine")
  })
})
