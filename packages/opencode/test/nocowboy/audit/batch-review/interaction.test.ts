/**
 * The deterministic half of `batch-review`: contract extraction, the
 * interaction surface, and the consequence that surface drives.
 *
 * These tests are the rule, not an example: every signal that may spend an LLM
 * call is asserted here, the skip path carries its recorded reason, and a
 * blocking finding routes only to the items the surface paired (never to the
 * whole batch). A contract is read from the item's diff (`+`/`-` lines) only,
 * so an unchanged shared import cannot inflate the surface.
 */

import { describe, expect, it } from "bun:test"
import {
  analyzeInteraction,
  contractOverlaps,
  extractContracts,
  extractContractsFromDiff,
  routeConsequence,
  splitUnifiedDiff,
  NO_INTERACTION_REASON,
  type BatchReviewFinding,
  type ContractKind,
} from "../../../../src/nocowboy/audit/batch-review"
import { runMergeQueue } from "../../../../src/nocowboy/roadmap/merge-queue"

/** One hunk with added lines; the diff is what the extractor reads. */
function addedDiff(path: string, lines: string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,1 +1,${lines.length + 1} @@`,
    " unchanged",
    ...lines.map((line) => `+${line}`),
  ].join("\n")
}

function removedDiff(path: string, line: string): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,2 +1,1 @@",
    `-${line}`,
    " unchanged",
  ].join("\n")
}

describe("contract extraction", () => {
  const cases: Array<{ kind: ContractKind; key: string; line: string }> = [
    { kind: "type", key: "type:User", line: "export interface User {" },
    { kind: "route", key: "route:POST /api/users", line: 'app.post("/api/users", handler)' },
    { kind: "schema", key: "schema:users", line: "CREATE TABLE users (id TEXT)" },
    { kind: "i18n", key: "i18n:settings.title", line: 't("settings.title")' },
    { kind: "permission", key: "permission:admin.write", line: 'requirePermission("admin.write")' },
    { kind: "config", key: "config:PORT", line: "const port = process.env.PORT" },
    { kind: "event", key: "event:user.created", line: 'bus.emit("user.created", payload)' },
  ]

  for (const entry of cases) {
    it(`reads a shared ${entry.kind} from an added line`, () => {
      const contracts = extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [entry.line]) })
      const found = contracts.find((contract) => contract.kind === entry.kind)
      expect(found).toBeDefined()
      expect(found?.key).toBe(entry.key)
      expect(found?.path).toBe("src/a.ts")
      expect(found?.removed).toBeUndefined()
    })
  }

  it("marks a removed declaration as removed instead of as a new contract", () => {
    const contracts = extractContracts({ path: "src/a.ts", diff: removedDiff("src/a.ts", "export type User = { id: string }") })
    const removed = contracts.find((contract) => contract.key === "type:User")
    expect(removed?.removed).toBe(true)
  })

  it("does not read unchanged context lines: only a change touches a contract", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      ' import { User } from "./types"',
      "-const before = 1",
      "+const after = 1",
    ].join("\n")
    expect(extractContracts({ path: "src/a.ts", diff })).toEqual([])
  })

  it("attributes each file in a combined diff to its own path", () => {
    const combined = [
      addedDiff("src/a.ts", ['export interface User {']),
      addedDiff("src/b.ts", ['i18n.t("welcome")']),
    ].join("\n")
    const files = splitUnifiedDiff(combined)
    expect(files.map((file) => file.path)).toEqual(["src/a.ts", "src/b.ts"])
    const contracts = extractContractsFromDiff(combined)
    expect(contracts.map((contract) => `${contract.path}:${contract.key}`)).toEqual([
      "src/a.ts:type:User",
      "src/b.ts:i18n:welcome",
    ])
  })

  it("flattens a locale JSON file into i18n keys when there is no diff", () => {
    const contracts = extractContracts({
      path: "locales/en.json",
      content: JSON.stringify({ settings: { title: "Settings" }, close: "Close" }),
    })
    expect(contracts.map((contract) => contract.key).sort()).toEqual(["i18n:close", "i18n:settings.title"])
  })
})

describe("interaction surface", () => {
  const kinds: Array<{ kind: ContractKind; line: string }> = [
    { kind: "type", line: "export type User = { id: string }" },
    { kind: "route", line: 'router.get("/users", handler)' },
    { kind: "schema", line: "ALTER TABLE users ADD COLUMN email TEXT" },
    { kind: "i18n", line: 'i18n.t("users.title")' },
    { kind: "permission", line: 'can("users.read")' },
    { kind: "config", line: "const flag = process.env.FEATURE_USERS" },
    { kind: "event", line: 'publish("users.changed", payload)' },
  ]

  for (const entry of kinds) {
    it(`detects a shared ${entry.kind} across disjoint files`, () => {
      const left = extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [entry.line]) })
      const right = extractContracts({ path: "src/b.ts", diff: addedDiff("src/b.ts", [entry.line]) })
      const surface = analyzeInteraction({
        items: [
          { id: "a", changed: ["src/a.ts"], contracts: left },
          { id: "b", changed: ["src/b.ts"], contracts: right },
        ],
      })
      expect(surface.present).toBe(true)
      expect(surface.contracts.map((overlap) => overlap.kind)).toEqual([entry.kind])
      expect(surface.pairs.map((pair) => `${pair.a}<->${pair.b}`)).toEqual(["a<->b"])
      expect(surface.reasons.some((reason) => reason.includes(`shared contract ${entry.kind}`))).toBe(true)
    })
  }

  it("detects two items changing the same file", () => {
    const surface = analyzeInteraction({
      items: [
        { id: "a", changed: ["src/shared.ts"] },
        { id: "b", changed: ["src/shared.ts"] },
      ],
    })
    expect(surface.present).toBe(true)
    expect(surface.reasons[0]).toContain("shared file")
    expect(surface.surface.windows).toEqual([["a"], ["b"]])
  })

  it("detects a one-hop neighbour even when the files differ", () => {
    const surface = analyzeInteraction({
      items: [
        { id: "a", changed: ["src/types.ts"] },
        { id: "b", changed: ["src/consumer.ts"] },
      ],
      neighbors: { "src/types.ts": ["src/consumer.ts"] },
    })
    expect(surface.present).toBe(true)
    expect(surface.reasons[0]).toContain("shared neighbor")
  })

  it("records the neighbour signal as checked only when a graph was supplied", () => {
    const without = analyzeInteraction({ items: [{ id: "a", changed: ["x"] }, { id: "b", changed: ["y"] }] })
    expect(without.checked).not.toContain("shared neighbor")
    const withGraph = analyzeInteraction({
      items: [{ id: "a", changed: ["x"] }, { id: "b", changed: ["y"] }],
      neighbors: {},
    })
    expect(withGraph.checked).toContain("shared neighbor")
  })

  it("detects declared depends_on between disjoint items", () => {
    const surface = analyzeInteraction({
      items: [
        { id: "a", changed: ["src/a.ts"], dependsOn: ["b"] },
        { id: "b", changed: ["src/b.ts"] },
      ],
    })
    expect(surface.present).toBe(true)
    expect(surface.reasons[0]).toContain("declared dependency")
  })

  it("skips a disjoint batch with the recorded reason and every checked signal", () => {
    const surface = analyzeInteraction({
      items: [
        { id: "a", changed: ["src/a.ts"] },
        { id: "b", changed: ["src/b.ts"] },
      ],
    })
    expect(surface.present).toBe(false)
    expect(surface.reasons).toEqual([NO_INTERACTION_REASON])
    expect(surface.checked).toEqual(["shared file", "shared contract", "declared dependency"])
    expect(surface.contracts).toEqual([])
    expect(surface.pairs).toEqual([])
  })

  it("pairs the two items that changed the same contract, not the whole batch", () => {
    const line = "export type User = { id: string }"
    const contractsA = extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [line]) })
    const contractsC = extractContracts({ path: "src/c.ts", diff: addedDiff("src/c.ts", [line]) })
    const surface = analyzeInteraction({
      items: [
        { id: "a", changed: ["src/a.ts"], contracts: contractsA },
        { id: "c", changed: ["src/c.ts"], contracts: contractsC },
        { id: "disjoint", changed: ["src/d.ts"] },
      ],
    })
    expect(surface.pairs).toHaveLength(1)
    expect(surface.pairs[0]?.reasons.some((reason) => reason.includes("type:User"))).toBe(true)
    expect(surface.pairs[0]?.a).toBe("a")
    expect(surface.pairs[0]?.b).toBe("c")
  })

  it("rejects a duplicate contract from ONE item as an interaction (contracts are about items)", () => {
    const contracts = extractContracts({
      path: "src/a.ts",
      diff: addedDiff("src/a.ts", ['export type User = { id: string }', 't("user.title")']),
    })
    const overlaps = contractOverlaps([{ id: "a", contracts }])
    expect(overlaps).toEqual([])
  })
})

function blockingFinding(affectedItems: string[], overrides: Partial<BatchReviewFinding> = {}): BatchReviewFinding {
  return {
    id: `af_${"a".repeat(32)}`,
    contract: "type",
    severity: "error",
    confidence: "confirmed",
    path: "src/a.ts",
    line: 1,
    quote: "export type User = { id: string }",
    reasoning: "the shared type changed twice in one batch",
    repro: "run batch-review on the same stack",
    evidence: ["src/a.ts:1: export type User = { id: string }"],
    affectedItems,
    blocking: true,
    message: "the shared type has two shapes",
    ...overrides,
  }
}

describe("consequence wiring from the interaction surface", () => {
  it("routes a blocking finding to exactly the affected items and refuses merge + next batch", () => {
    const verdict = routeConsequence({
      status: "blocked",
      findings: [blockingFinding(["a", "c"])],
    })
    expect(verdict).toMatchObject({
      allowMerge: false,
      allowNextBatch: false,
      reopen: ["a", "c"],
      backlog: [],
      hypothesis: [],
    })
  })

  it("keeps a hypothesis visible without re-opening any item", () => {
    const verdict = routeConsequence({
      status: "pass",
      findings: [blockingFinding(["a", "c"], { confidence: "hypothesis", blocking: false })],
    })
    expect(verdict.allowMerge).toBe(true)
    expect(verdict.allowNextBatch).toBe(true)
    expect(verdict.reopen).toEqual([])
    expect(verdict.hypothesis).toHaveLength(1)
  })

  it("an unchecked review refuses both merge and next batch even with no findings", () => {
    const verdict = routeConsequence({ status: "unchecked", findings: [] })
    expect(verdict).toMatchObject({ allowMerge: false, allowNextBatch: false, reopen: [] })
  })
})

describe("merge queue seam", () => {
  it("reviews after the stack verifies and before the first merge", async () => {
    const order: string[] = []
    const result = await runMergeQueue({
      ids: ["a", "b"],
      prepare: async () => {
        order.push("prepare")
        return { ok: true }
      },
      verify: async () => {
        order.push("verify")
        return { ok: true }
      },
      review: async () => {
        order.push("review")
        return { ok: true }
      },
      merge: async (id) => {
        order.push(`merge:${id}`)
        return { ok: true }
      },
    })
    expect(result.ok).toBe(true)
    expect(order).toEqual(["prepare", "verify", "review", "merge:a", "merge:b"])
  })

  it("refuses the whole stack on a blocking verdict, with nothing merged", async () => {
    const merged: string[] = []
    const result = await runMergeQueue({
      ids: ["a", "b"],
      prepare: async () => ({ ok: true }),
      verify: async () => ({ ok: true }),
      review: async () => ({ ok: false, error: "batch-review BLOCKED: shared type has two shapes" }),
      merge: async (id) => {
        merged.push(id)
        return { ok: true }
      },
    })
    expect(result.ok).toBe(false)
    expect(result.merged).toEqual([])
    expect(merged).toEqual([])
    expect(result.error).toContain("batch-review")
  })

  it("does not review a stack whose verification is red", async () => {
    let reviews = 0
    const result = await runMergeQueue({
      ids: ["a", "b"],
      prepare: async () => ({ ok: true }),
      verify: async () => ({ ok: false, output: "boom" }),
      review: async () => {
        reviews += 1
        return { ok: true }
      },
      merge: async () => ({ ok: true }),
    })
    expect(result.ok).toBe(false)
    expect(reviews).toBe(0)
  })
})

