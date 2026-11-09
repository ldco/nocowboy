/**
 * End-to-end acceptance for `batch-review`.
 *
 * The deterministic interaction surface is covered in `interaction.test.ts`.
 * This file covers the engine and its wiring: the zero-LLM skip, the evidence
 * gate, the blocking consequence, specialist coverage/budget, the cache, the
 * durable prior-verdict gate, the merge-queue seam and a real `finishQueue`
 * batch (blocked first, remediated and merged second).
 */

import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BATCH_REVIEW_CACHE_PATH,
  batchReviewAllowsMerge,
  batchReviewCacheKey,
  createMemoryBatchReviewCache,
  extractContracts,
  runBatchReview,
  type BatchReviewAgent,
  type BatchReviewAgentRequest,
  type BatchReviewItem,
  type BatchReviewVerdict,
} from "../../../../src/nocowboy/audit/batch-review"
import {
  BATCH_REVIEW_STATE_PATH,
  batchReviewPromotionGate,
  createBatchReviewGate,
  readBatchReviewState,
  writeBatchReviewState,
} from "../../../../src/nocowboy/audit/batch-review/production"
import { runMergeQueue } from "../../../../src/nocowboy/roadmap/merge-queue"
import { finishQueue, start, worktreePath } from "../../../../src/nocowboy/roadmap/task-worktree"
import { readFeatureStatus } from "../../../../src/nocowboy/roadmap/archive"
import { writeReviewSection, worktreeTree } from "../../../../src/nocowboy/roadmap/merge-artifact"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tmpRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "nocowboy-batch-review-"))
  roots.push(root)
  return root
}

const USER_LINE = "export type User = { id: string }"

function addedDiff(file: string, lines: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,1 +1,${lines.length + 1} @@`,
    " unchanged",
    ...lines.map((line) => `+${line}`),
  ].join("\n")
}

/** Two items that share a type contract but no file: an interaction surface. */
function interactingItems(): [BatchReviewItem, BatchReviewItem] {
  return [
    {
      id: "a",
      changed: ["src/a.ts"],
      diff: addedDiff("src/a.ts", [USER_LINE]),
      contracts: extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [USER_LINE]) }),
    },
    {
      id: "b",
      changed: ["src/b.ts"],
      diff: addedDiff("src/b.ts", [USER_LINE]),
      contracts: extractContracts({ path: "src/b.ts", diff: addedDiff("src/b.ts", [USER_LINE]) }),
    },
  ]
}

function disjointItems(): [BatchReviewItem, BatchReviewItem] {
  return [
    { id: "a", changed: ["src/a.ts"], diff: addedDiff("src/a.ts", ["const a = 1"]) },
    { id: "b", changed: ["src/b.ts"], diff: addedDiff("src/b.ts", ["const b = 2"]) },
  ]
}

function claim(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    file: "src/a.ts",
    line: 1,
    quote: USER_LINE,
    reasoning: "a renames the shared type b still constructs",
    claim: "the shared type has two shapes after the batch",
    affectedItems: ["a", "b"],
    severity: "error",
    confidence: "confirmed",
    contract: "type",
    repro: "run the batch review on the same stack",
    ...overrides,
  }
}

interface FakeAgent extends BatchReviewAgent {
  requests: BatchReviewAgentRequest[]
}

function fakeAgent(
  answer: unknown | ((request: BatchReviewAgentRequest) => unknown),
  costUsd = 0,
): FakeAgent {
  const requests: BatchReviewAgentRequest[] = []
  return {
    requests,
    analyze: async (request) => {
      requests.push(request)
      return typeof answer === "function" ? answer(request) : answer
    },
    usage: () => ({ costUsd, calls: requests.length, model: "fake/reviewer" }),
  }
}

function files(map: Record<string, string>): (file: string) => string | undefined {
  return (file) => map[file]
}

function verdict(overrides: Partial<BatchReviewVerdict> = {}): BatchReviewVerdict {
  return {
    version: 1,
    batchId: "a+b",
    status: "pass",
    reason: "no cross-item defect found",
    interaction: { present: true, reasons: [], checked: [], windows: [], pairs: [], contracts: [] },
    reviewedItems: ["a", "b"],
    findings: [],
    rejected: [],
    consequence: { allowMerge: true, allowNextBatch: true, reopen: [], backlog: [], hypothesis: [] },
    budget: { bytes: 0, maxBytes: 0, truncated: false, dropped: [] },
    cost: { costUsd: 0, calls: 0 },
    cache: { hit: false },
    scope: { hash: "", bytes: 0, truncated: false, dropped: [], specialists: [], uncheckedDomains: [] },
    elapsedMs: 0,
    ruleVersion: "1.0.0",
    ...overrides,
  }
}

describe("batch-review skips without a surface", () => {
  it("records `no interaction surface` and spends zero LLM calls", async () => {
    const agent = fakeAgent({ findings: [] })
    const result = await runBatchReview({ items: disjointItems(), agent })

    expect(result.status).toBe("skipped")
    expect(result.reason).toBe("no interaction surface")
    expect(result.interaction.present).toBe(false)
    expect(result.interaction.checked).toEqual(["shared file", "shared contract", "declared dependency"])
    expect(agent.requests).toHaveLength(0)
    expect(result.cost).toEqual({ costUsd: 0, calls: 0 })
    expect(result.consequence.allowMerge).toBe(true)
    expect(result.consequence.allowNextBatch).toBe(true)
  })

  it("records a single-item batch and never builds the agent", async () => {
    let built = 0
    const result = await runBatchReview({
      items: [{ id: "solo", changed: ["src/a.ts"] }],
      agent: () => {
        built += 1
        return fakeAgent({ findings: [] })
      },
    })
    expect(result.status).toBe("skipped")
    expect(result.reason).toBe("batch has a single item")
    expect(built).toBe(0)
  })

  it("reports a broken agent factory as unchecked, never as a pass", async () => {
    const result = await runBatchReview({
      items: interactingItems(),
      agent: () => {
        throw new Error("audit.semantic is invalid: model must be provider/model")
      },
    })
    expect(result.status).toBe("unchecked")
    expect(result.reason).toContain("audit.semantic is invalid")
    expect(result.consequence.allowMerge).toBe(false)
    expect(result.consequence.allowNextBatch).toBe(false)
  })
})

describe("batch-review evidence gate", () => {
  it("keeps a fully evidenced claim and rejects the rest with named problems", async () => {
    const agent = fakeAgent({
      findings: [
        claim(),
        claim({ line: undefined }),
        claim({ quote: "this line does not exist in the file" }),
        claim({ affectedItems: [] }),
        claim({ confidence: "certain" }),
      ],
    })
    const result = await runBatchReview({
      items: interactingItems(),
      agent,
      readFile: files({ "src/a.ts": `${USER_LINE}\n` }),
      budget: { maxSpecialists: 0 },
    })

    expect(result.status).toBe("blocked")
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({
      path: "src/a.ts",
      line: 1,
      quote: USER_LINE,
      affectedItems: ["a", "b"],
      blocking: true,
    })
    expect(result.rejected).toHaveLength(4)
    const problems = result.rejected.flatMap((rejection) => rejection.problems).join("\n")
    expect(problems).toContain("line is missing")
    expect(problems).toContain("quote not found")
    expect(problems).toContain("affectedItems is missing")
    expect(problems).toContain("confidence must be one of")
  })

  it("rejects a claim about a file outside the interaction surface", async () => {
    const result = await runBatchReview({
      items: interactingItems(),
      agent: fakeAgent({ findings: [claim({ file: "src/unrelated.ts" })] }),
      budget: { maxSpecialists: 0 },
    })
    expect(result.findings).toEqual([])
    expect(result.rejected[0]?.problems.join(" ")).toContain("not part of the batch's interaction surface")
    expect(result.status).toBe("pass")
  })

  it("rejects a second item finding alone (the batch reviewer is not a re-review)", async () => {
    // The validator cannot know intent, but a claim must name at least one item
    // from this batch; an empty list is rejected, so "noticing" never becomes
    // evidence.
    const result = await runBatchReview({
      items: interactingItems(),
      agent: fakeAgent({ findings: [claim({ affectedItems: ["c"] })] }),
      budget: { maxSpecialists: 0 },
    })
    expect(result.findings).toEqual([])
    expect(result.rejected[0]?.problems.join(" ")).toContain("not in this batch")
  })
})

describe("batch-review consequence", () => {
  it("a confirmed blocking finding refuses merge and next batch and re-opens both items", async () => {
    const result = await runBatchReview({
      items: interactingItems(),
      agent: fakeAgent({ findings: [claim()] }),
      budget: { maxSpecialists: 0 },
    })

    expect(result.status).toBe("blocked")
    expect(batchReviewAllowsMerge(result)).toBe(false)
    expect(result.consequence).toMatchObject({
      allowMerge: false,
      allowNextBatch: false,
      reopen: ["a", "b"],
      backlog: [],
    })
    expect(result.consequence.hypothesis).toEqual([])
  })

  it("a hypothesis is visible but never blocks", async () => {
    const result = await runBatchReview({
      items: interactingItems(),
      agent: fakeAgent({ findings: [claim({ confidence: "hypothesis" })] }),
      budget: { maxSpecialists: 0 },
    })

    expect(result.status).toBe("pass")
    expect(result.consequence.allowMerge).toBe(true)
    expect(result.findings[0]?.blocking).toBe(false)
    expect(result.consequence.hypothesis).toEqual([result.findings[0]!.id])
    expect(result.consequence.reopen).toEqual([])
  })

  it("a non-blocking confirmed finding routes to the backlog inbox, not to a re-open", async () => {
    const result = await runBatchReview({
      items: interactingItems(),
      agent: fakeAgent({ findings: [claim({ severity: "warning" })] }),
      budget: { maxSpecialists: 0 },
    })

    expect(result.status).toBe("pass")
    expect(result.consequence.allowMerge).toBe(true)
    expect(result.consequence.reopen).toEqual([])
    expect(result.consequence.backlog).toHaveLength(1)
    expect(result.consequence.backlog[0]?.path).toContain("docs/backlog/")
  })
})

describe("batch-review specialists and budget", () => {
  it("routes shared permission and route contracts to security and api-db", async () => {
    const permission = 'requirePermission("admin.write")'
    const route = 'app.post("/users", handler)'
    const items: BatchReviewItem[] = [
      {
        id: "a",
        changed: ["src/a.ts"],
        diff: addedDiff("src/a.ts", [permission, route]),
        contracts: extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [permission, route]) }),
      },
      {
        id: "b",
        changed: ["src/b.ts"],
        diff: addedDiff("src/b.ts", [permission, route]),
        contracts: extractContracts({ path: "src/b.ts", diff: addedDiff("src/b.ts", [permission, route]) }),
      },
    ]
    const agent = fakeAgent({ findings: [] })
    const result = await runBatchReview({ items, agent })

    expect(result.scope.specialists).toEqual(["security", "api-db"])
    expect(agent.requests.map((request) => request.role)).toEqual(["reviewer", "security", "api-db"])
    expect(result.status).toBe("pass")
  })

  it("marks the batch unchecked when a specialist fails and never a clean pass", async () => {
    const permission = 'requirePermission("admin.write")'
    const route = 'app.post("/users", handler)'
    const items: BatchReviewItem[] = [
      {
        id: "a",
        changed: ["src/a.ts"],
        diff: addedDiff("src/a.ts", [permission, route]),
        contracts: extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [permission, route]) }),
      },
      {
        id: "b",
        changed: ["src/b.ts"],
        diff: addedDiff("src/b.ts", [permission, route]),
        contracts: extractContracts({ path: "src/b.ts", diff: addedDiff("src/b.ts", [permission, route]) }),
      },
    ]
    const agent = fakeAgent((request: BatchReviewAgentRequest) => {
      if (request.role === "api-db") throw new Error("provider timeout")
      return { findings: [] }
    })
    const result = await runBatchReview({ items, agent })

    expect(result.status).toBe("unchecked")
    expect(result.consequence.allowMerge).toBe(false)
    expect(result.scope.uncheckedDomains).toEqual(["api-db"])
    expect(result.reason).toContain("specialist coverage incomplete")
  })

  it("skips specialists once the cost ceiling is reached", async () => {
    const permission = 'requirePermission("admin.write")'
    const route = 'app.post("/users", handler)'
    const items: BatchReviewItem[] = [
      {
        id: "a",
        changed: ["src/a.ts"],
        diff: addedDiff("src/a.ts", [permission, route]),
        contracts: extractContracts({ path: "src/a.ts", diff: addedDiff("src/a.ts", [permission, route]) }),
      },
      {
        id: "b",
        changed: ["src/b.ts"],
        diff: addedDiff("src/b.ts", [permission, route]),
        contracts: extractContracts({ path: "src/b.ts", diff: addedDiff("src/b.ts", [permission, route]) }),
      },
    ]
    const agent = fakeAgent({ findings: [] }, 5)
    const result = await runBatchReview({ items, agent, budget: { maxCostUsd: 1 } })

    expect(result.status).toBe("unchecked")
    expect(result.scope.uncheckedDomains).toEqual(["security", "api-db"])
  })

  it("truncates one oversized diff and names it instead of pretending it reviewed it", async () => {
    const items = interactingItems()
    items[0] = { ...items[0]!, diff: `${items[0]!.diff}\n${"+".repeat(2_000)}` }
    const result = await runBatchReview({
      items,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0, maxItemDiffBytes: 200 },
    })
    expect(result.scope.truncated).toBe(true)
    expect(result.scope.dropped).toContain("item:a: diff truncated")
    expect(result.status).toBe("pass")
  })

  it("drops whole diffs and keeps the rendered scope inside the byte budget", async () => {
    const items: BatchReviewItem[] = interactingItems().map((item) => ({
      ...item,
      diff: `${item.diff}\n${"+".repeat(2_000)}`,
    }))
    const result = await runBatchReview({
      items,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0, maxBytes: 900, maxItemDiffBytes: 100_000 },
    })
    expect(result.scope.truncated).toBe(true)
    expect(result.scope.dropped).toContain("item:b: diff dropped")
    expect(result.scope.bytes).toBeLessThanOrEqual(900)
  })
})

describe("batch-review cache", () => {
  it("replays the same scope and model for free, but never for another model", async () => {
    const cache = createMemoryBatchReviewCache()
    const options = { items: interactingItems(), cache, model: "fake/reviewer", budget: { maxSpecialists: 0 } }

    const firstAgent = fakeAgent({ findings: [] })
    const first = await runBatchReview({ ...options, agent: firstAgent })
    expect(first.cache.hit).toBe(false)
    expect(firstAgent.requests).toHaveLength(1)

    const secondAgent = fakeAgent({ findings: [] })
    const second = await runBatchReview({ ...options, agent: secondAgent })
    expect(second.cache.hit).toBe(true)
    expect(second.status).toBe("pass")
    expect(secondAgent.requests).toHaveLength(0)

    const thirdAgent = fakeAgent({ findings: [] })
    const third = await runBatchReview({ ...options, model: "other/model", agent: thirdAgent })
    expect(third.cache.hit).toBe(false)
    expect(thirdAgent.requests).toHaveLength(1)
  })

  it("refuses a cache key without a model identity", () => {
    expect(() => batchReviewCacheKey({ scopeHash: "abc", model: "  " })).toThrow(/requires a model identity/)
  })
})

describe("batch-review durable gate and completion evidence", () => {
  it("blocks a different batch until the affected items are remediated, then records the pass", async () => {
    const root = tmpRoot()
    const items = interactingItems()
    const blocked = await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [claim()] }),
      model: "fake/reviewer",
      cache: createMemoryBatchReviewCache(),
      budget: { maxSpecialists: 0 },
    })({ items, batchId: "first" })
    expect(blocked.status).toBe("blocked")

    const state = readBatchReviewState(root)
    expect(state.ok).toBe(true)
    if (state.ok) {
      expect(state.state?.status).toBe("blocked")
      expect(state.state?.blockingItems).toEqual(["a", "b"])
      expect(state.state?.items?.a?.status).toBe("blocked")
    }
    expect(existsSync(path.join(root, BATCH_REVIEW_STATE_PATH))).toBe(true)

    // A different batch is refused before any model call.
    const otherAgent = fakeAgent({ findings: [] })
    const refused = await createBatchReviewGate({
      root,
      agent: otherAgent,
      model: "fake/reviewer",
      budget: { maxSpecialists: 0 },
    })({ items: [items[0]!, { id: "c", changed: ["src/c.ts"], diff: addedDiff("src/c.ts", [USER_LINE]) }], batchId: "other" })
    expect(refused.status).toBe("blocked")
    expect(refused.reason).toContain("must be remediated")
    expect(refused.findings).toEqual([])
    expect(otherAgent.requests).toHaveLength(0)

    // The remediation run re-reviews the same items and records the pass.
    const pass = await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [] }),
      model: "fake/reviewer",
      cache: createMemoryBatchReviewCache(),
      budget: { maxSpecialists: 0 },
    })({ items, batchId: "remediation" })
    expect(pass.status).toBe("pass")

    expect(batchReviewPromotionGate(root, ["a", "b"]).ok).toBe(true)
    const promotion = batchReviewPromotionGate(root, ["a", "b", "c"])
    expect(promotion.ok).toBe(false)
    if (!promotion.ok) expect(promotion.reason).toContain("no recorded batch-review verdict")
  })

  it("treats an unreadable ledger as a refusal, never as an implicit pass", async () => {
    const root = tmpRoot()
    mkdirSync(path.dirname(path.join(root, BATCH_REVIEW_STATE_PATH)), { recursive: true })
    writeFileSync(path.join(root, BATCH_REVIEW_STATE_PATH), "{not json")
    const promotion = batchReviewPromotionGate(root, ["a"])
    expect(promotion.ok).toBe(false)
    if (!promotion.ok) expect(promotion.reason).toContain("unreadable")

    const refused = await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0 },
    })({ items: interactingItems() })
    expect(refused.status).toBe("blocked")
    expect(refused.reason).toContain("delete")
  })

  it("does not gate a project that never used batch-review", () => {
    expect(batchReviewPromotionGate(tmpRoot(), ["legacy", "items"]).ok).toBe(true)
  })

  it("accepts a recorded skip (single item or no interaction surface) as evidence", async () => {
    const root = tmpRoot()
    await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0 },
    })({ items: [{ id: "solo", changed: ["src/a.ts"] }] })
    const promotion = batchReviewPromotionGate(root, ["solo"])
    expect(promotion.ok).toBe(true)
    if (promotion.ok) expect(promotion.state?.items?.solo?.status).toBe("skipped")
  })

  it("keeps an earlier item's verdict when a later batch writes the ledger", async () => {
    const root = tmpRoot()
    await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0 },
    })({ items: [{ id: "solo", changed: ["src/a.ts"] }] })
    await createBatchReviewGate({
      root,
      agent: fakeAgent({ findings: [] }),
      budget: { maxSpecialists: 0 },
    })({ items: interactingItems() })
    expect(batchReviewPromotionGate(root, ["solo", "a", "b"]).ok).toBe(true)
    expect(existsSync(path.join(root, BATCH_REVIEW_CACHE_PATH))).toBe(false)
  })
})

describe("finishQueue wiring", () => {
  function git(cwd: string, ...args: string[]): string {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
    return new TextDecoder().decode(result.stdout).trim()
  }

  function tmpRepo(): string {
    const root = tmpRoot()
    git(root, "init", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    writeFileSync(path.join(root, "README.md"), "initial\n")
    mkdirSync(path.join(root, "docs"), { recursive: true })
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify({
        features: [
          { id: "a", title: "A", status: "in_review", verify: ["test -f a.txt"] },
          { id: "b", title: "B", status: "in_review", verify: ["test -f b.txt"] },
        ],
      }),
    )
    writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
    writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
    git(root, "add", "-A")
    git(root, "commit", "-m", "initial")
    return root
  }

  function recordReview(root: string, id: string): void {
    const tree = worktreeTree(worktreePath(root, id))
    if (!tree.ok) throw new Error(tree.error)
    const written = writeReviewSection(root, id, {
      verdict: "APPROVED",
      reviewer: { agent: "reviewer", model: "reviewer-vendor/model-b" },
      author: { agent: "worker", model: "worker-vendor/model-a" },
      reviewed_tree: tree.tree,
      ac: [{ id: "AC1", status: "pass", evidence: "covered by the batch-review test" }],
      checks: [],
      at: "2026-01-01T00:00:00.000Z",
    })
    if (!written.ok) throw new Error(written.error)
  }

  it("reads shared i18n keys from locale JSON files in the worktree", async () => {
    const root = tmpRepo()
    // The verify directives in tmpRepo point at a.txt/b.txt; this test only
    // needs the batch review, so it passes a verifier override that matches.
    for (const id of ["a", "b"]) {
      const started = await start({ root, id })
      expect(started.ok).toBe(true)
      if (!started.ok) throw new Error(started.error)
      mkdirSync(path.join(started.info.directory, "locales"), { recursive: true })
      writeFileSync(
        path.join(started.info.directory, "locales", "en.json"),
        JSON.stringify({ common: { save: `${id} save` } }),
      )
      writeFileSync(path.join(started.info.directory, `${id}.txt`), "present\n")
      recordReview(root, id)
    }

    const blocked = await finishQueue({
      root,
      ids: ["a", "b"],
      batchReview: createBatchReviewGate({
        root,
        agent: fakeAgent({
          findings: [
            {
              file: "locales/en.json",
              line: 1,
              quote: '\"save\"',
              reasoning: "the same locale key is defined twice with different text",
              claim: "two owners for common.save",
              affectedItems: ["a", "b"],
              severity: "error",
              confidence: "confirmed",
              contract: "i18n",
            },
          ],
        }),
        model: "fake/reviewer",
        cache: createMemoryBatchReviewCache(),
        budget: { maxSpecialists: 0 },
      }),
    })

    expect(blocked.ok).toBe(false)
    expect(blocked.batchReview?.status).toBe("blocked")
    expect(blocked.batchReview?.interaction.contracts.map((overlap) => overlap.key)).toContain("i18n:common.save")
    expect(existsSync(path.join(root, "locales", "en.json"))).toBe(false)
  }, 120_000)

  it("forwards the one-hop neighbours to the production gate (neighbour-only batch)", async () => {
    const root = tmpRoot()
    git(root, "init", "-b", "main")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    mkdirSync(path.join(root, "src"), { recursive: true })
    // The import graph is the TRUNK graph: both files must exist before the
    // batch so the edge is visible. The items only modify them.
    writeFileSync(path.join(root, "src", "types.ts"), "export type User = { id: string }\n")
    writeFileSync(
      path.join(root, "src", "consumer.ts"),
      'import { User } from "./types"\n\nexport const id = (u: User) => u.id\n',
    )
    writeFileSync(path.join(root, "README.md"), "initial\n")
    writeFileSync(path.join(root, ".gitignore"), ".nocowboy/\n")
    mkdirSync(path.join(root, "docs"), { recursive: true })
    writeFileSync(
      path.join(root, "docs", "roadmap.json"),
      JSON.stringify({
        features: [
          { id: "a", title: "A", status: "in_review", verify: ["test -f src/types.ts"] },
          { id: "b", title: "B", status: "in_review", verify: ["test -f src/consumer.ts"] },
        ],
      }),
    )
    writeFileSync(path.join(root, "docs", "ROADMAP.md"), "# Roadmap\n")
    git(root, "add", "-A")
    git(root, "commit", "-m", "initial")

    for (const id of ["a", "b"]) {
      const started = await start({ root, id })
      expect(started.ok).toBe(true)
      if (!started.ok) throw new Error(started.error)
      if (id === "a") {
        // A type change in src/types.ts.
        writeFileSync(
          path.join(started.info.directory, "src", "types.ts"),
          "export type User = { id: string; email: string }\n",
        )
      } else {
        // Only a body change: no shared contract, no shared file.
        writeFileSync(
          path.join(started.info.directory, "src", "consumer.ts"),
          'import { User } from "./types"\n\nexport const id = (u: User) => u.id.trim()\n',
        )
      }
      recordReview(root, id)
    }

    const agent = fakeAgent({
      findings: [
        {
          file: "src/types.ts",
          line: 1,
          quote: "export type User = { id: string; email: string }",
          reasoning: "item a changed the shape of the type item b consumes",
          claim: "the consumer contradicts the new type shape",
          affectedItems: ["a", "b"],
          severity: "error",
          confidence: "confirmed",
          contract: "type",
        },
      ],
    })
    const blocked = await finishQueue({
      root,
      ids: ["a", "b"],
      batchReview: createBatchReviewGate({
        root,
        agent,
        model: "fake/reviewer",
        cache: createMemoryBatchReviewCache(),
        budget: { maxSpecialists: 0 },
      }),
    })

    expect(blocked.ok).toBe(false)
    expect(blocked.batchReview?.interaction.present).toBe(true)
    expect(blocked.batchReview?.interaction.reasons.some((reason) => reason.includes("shared neighbor"))).toBe(true)
    // Neighbour-only: no shared file and no shared contract widened the surface.
    expect(blocked.batchReview?.interaction.contracts).toEqual([])
    // The agent ran: the seam forwarded neighbours instead of skipping the batch.
    expect(agent.requests).toHaveLength(1)
    expect(readFileSync(path.join(root, "src", "types.ts"), "utf8")).toContain("id: string }")
  }, 120_000)

  it("blocks the merge on a cross-item finding, then merges the remediated batch", async () => {
    const root = tmpRepo()
    for (const id of ["a", "b"]) {
      const started = await start({ root, id })
      expect(started.ok).toBe(true)
      if (!started.ok) throw new Error(started.error)
      // The same i18n key in two disjoint files is a shared contract, so the
      // batch has an interaction surface without sharing a file.
      writeFileSync(path.join(started.info.directory, `${id}.txt`), 't("common.save")\n')
      recordReview(root, id)
    }

    const blockingAgent = fakeAgent({
      findings: [
        {
          file: "a.txt",
          line: 1,
          quote: 't("common.save")',
          reasoning: "both items define the same translation key with different meaning",
          claim: "the shared i18n key has two owners",
          affectedItems: ["a", "b"],
          severity: "error",
          confidence: "confirmed",
          contract: "i18n",
        },
      ],
    })
    const blocked = await finishQueue({
      root,
      ids: ["a", "b"],
      batchReview: createBatchReviewGate({
        root,
        agent: blockingAgent,
        model: "fake/reviewer",
        cache: createMemoryBatchReviewCache(),
        budget: { maxSpecialists: 0 },
      }),
    })

    expect(blocked.ok).toBe(false)
    expect(blocked.merged).toEqual([])
    expect(blocked.batchReview?.status).toBe("blocked")
    expect(blocked.error ?? "").toContain("batch-review")
    expect(existsSync(path.join(root, "a.txt"))).toBe(false)
    expect(existsSync(path.join(root, "b.txt"))).toBe(false)
    expect(existsSync(worktreePath(root, "a"))).toBe(true)
    expect(readFeatureStatus(root, "a")).toBe("in_review")

    // Remediation run: the prior gate allows the same items and a clean review
    // lets the stack merge.
    const merged = await finishQueue({
      root,
      ids: ["a", "b"],
      batchReview: createBatchReviewGate({
        root,
        agent: fakeAgent({ findings: [] }),
        model: "fake/reviewer",
        cache: createMemoryBatchReviewCache(),
        budget: { maxSpecialists: 0 },
      }),
    })
    expect(merged.ok).toBe(true)
    expect(merged.merged).toEqual(["a", "b"])
    expect(merged.batchReview?.status).toBe("pass")
    expect(readFeatureStatus(root, "a")).toBe("merged")
    expect(readFeatureStatus(root, "b")).toBe("merged")
    expect(batchReviewPromotionGate(root, ["a", "b"]).ok).toBe(true)
  }, 120_000)
})
