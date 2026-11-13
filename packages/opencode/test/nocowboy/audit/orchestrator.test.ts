import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFinding, type AuditFinding } from "../../../src/nocowboy/audit/finding"
import {
  ORCHESTRATOR_DOMAINS,
  aggregateBatchReview,
  createCompletionAuditDomain,
  createProjectAuditDomain,
  formatAuditOrchestratorResult,
  isOrchestratorDomainId,
  orchestratorReportPath,
  orchestratorSettingsFromConfig,
  renderRoadmapSection,
  runAuditOrchestrator,
  toAuditReportReview,
  treeFingerprint,
  type AuditBudgetState,
  type AuditDomain,
  type AuditDomainOutcome,
  type AuditOrchestratorDeps,
  type BatchReviewAggregate,
} from "../../../src/nocowboy/audit/orchestrator"
import type { FullAuditReportResult } from "../../../src/nocowboy/audit/full-report"
import type { GitText } from "../../../src/nocowboy/audit/markdown"
import type { AuditWorkflowResult } from "../../../src/nocowboy/audit/workflow"
import type { AuditRun } from "../../../src/nocowboy/roadmap/audit"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const DATE = "2026-01-02"

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), "audit-orchestrator-"))
  roots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features: [] }, null, 2))
  return root
}

/** Deterministic git: no repository, no clock. */
function git(head = "head-1", status = ""): GitText {
  return (args) => {
    if (args[0] === "rev-parse") return head
    if (args[0] === "status") return status
    if (args[0] === "log") return DATE
    return undefined
  }
}

function finding(overrides: Partial<AuditFinding> = {}): AuditFinding {
  return createFinding({
    language: "typescript",
    ruleId: "quality-ratchet/as-any",
    ruleVersion: "1.0.0",
    severity: "warning",
    confidence: "confirmed",
    detector: "deterministic",
    path: "src/a.ts",
    line: 3,
    symbol: "value",
    evidence: ["`as any`"],
    repro: "bun scripts/quality-ratchet.ts",
    message: "`as any` hides a type error",
    ...overrides,
  })
}

/** The smallest workflow result the shared report renderer accepts. */
function workflow(findings: readonly AuditFinding[] = [finding()], exitCode = 0): AuditWorkflowResult {
  const confirmed = findings.filter((entry) => entry.confidence === "confirmed")
  const hypothesis = findings.filter((entry) => entry.confidence !== "confirmed")
  return {
    mode: "full",
    root: ".",
    findings: [...findings],
    groups: [],
    coverage: { languages: [], unknownLanguages: [], findings: findings.length },
    withRules: ["typescript"],
    withoutRules: [],
    targets: findings.length > 0 ? ["src/a.ts"] : [],
    changed: [],
    precision: { ok: true, cases: 1, false: 0, downgraded: [] },
    sections: { confirmed: [...confirmed], hypothesis: [...hypothesis], unchecked: [] },
    stacks: { findings: [], detection: { stacks: [], unsupported: [], packages: 0 }, coverage: [], rules: [], prompts: [] },
    uncoveredChanged: [],
    incomplete: false,
    exitCode,
    ratchet: {
      ok: exitCode === 0,
      exitCode,
      comparison: { newFindings: [], legacyFindings: [...findings], fixed: [], unseen: [], outOfScope: [], ok: exitCode === 0 },
      blockers: [],
      belowThreshold: [],
      hypothesis: [],
      counts: { baseline: 0, current: findings.length, new: 0, legacy: findings.length, fixed: 0 },
    },
  }
}

function auditRun(overrides: Partial<AuditRun> = {}): AuditRun {
  return {
    ok: true,
    mode: "full",
    command: "bun run scripts/verify-roadmap.ts --all",
    head: "head-1",
    done: 4,
    total: 5,
    inProgress: [],
    output: "",
    durationMs: 1200,
    promoted: [],
    returned: [],
    warnings: [],
    ...overrides,
  }
}

function reports(overrides: Partial<FullAuditReportResult> = {}): FullAuditReportResult {
  return {
    ok: true,
    cancelled: false,
    exitCode: 0,
    findings: 1,
    confirmed: 1,
    hypothesis: 0,
    unchecked: 0,
    layer: "project-audit",
    markdown: "# project audit\n",
    ...overrides,
  }
}

const EMPTY_BATCH: BatchReviewAggregate = {
  runIds: [],
  runs: 0,
  verdicts: 0,
  approved: 0,
  rejected: 0,
  accepted: 0,
  sampled: 0,
  reReviewed: 0,
  confirmed: 0,
  pending: 0,
  escaped: 0,
  escapedFindings: 0,
  precision: null,
  invalidLines: 0,
  belowThresholdRuns: [],
}

function budgetState(overrides: Partial<AuditBudgetState> = {}): AuditBudgetState {
  return {
    limits: { maxDurationMs: 1000, maxTokens: 10, maxCostUsd: 1 },
    tokensUsed: 0,
    costUsdUsed: 0,
    elapsedMs: 5,
    remainingMs: 995,
    stop: null,
    ...overrides,
  }
}

function fakeDomain(id: "project" | "completion", run: AuditDomain["run"]): AuditDomain {
  return { id, title: `fake ${id}`, llm: id === "project", run }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  const box: { resolve: () => void } = { resolve: () => {} }
  const promise = new Promise<void>((resolve) => {
    box.resolve = resolve
  })
  return { promise, resolve: () => box.resolve() }
}


/** A REAL git repository: the fingerprint must be proven against actual git. */
function gitRepo(): string {
  const root = tree()
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
    }
  }
  run("init", "-q")
  run("config", "user.email", "audit@example.com")
  run("config", "user.name", "Audit")
  run("add", "-A")
  run("commit", "-q", "-m", "init")
  return root
}

function options(root: string, overrides: Partial<Parameters<typeof runAuditOrchestrator>[0]> = {}) {
  return { root, date: DATE, resume: false, checkpointPath: null as string | null, ...overrides }
}

describe("the orchestrator domains", () => {
  test("knows exactly two domains and refuses an unknown one", async () => {
    expect([...ORCHESTRATOR_DOMAINS]).toEqual(["project", "completion"])
    expect(isOrchestratorDomainId("project")).toBe(true)
    expect(isOrchestratorDomainId("complete")).toBe(false)
    const root = tree()
    const result = await runAuditOrchestrator(options(root, { domains: ["nope" as never] }), { gitText: git() })
    expect(result.exitCode).toBe(2)
    expect(result.error).toContain("unknown audit domain")
  })

  test("reads audit.orchestrator from config and refuses a bad policy", () => {
    expect(orchestratorSettingsFromConfig({})).toBeUndefined()
    expect(
      orchestratorSettingsFromConfig({
        audit: { orchestrator: { domains: ["completion", "completion"], concurrency: 1, resume: false } },
      }),
    ).toEqual({ domains: ["completion"], concurrency: 1, resume: false })
    expect(() =>
      orchestratorSettingsFromConfig({ audit: { orchestrator: { domains: ["nope" as never] } } }),
    ).toThrow(/unknown audit domain/)
    expect(() => orchestratorSettingsFromConfig({ audit: { orchestrator: { max_tokens: -1 } } })).toThrow(
      /non-negative/,
    )
  })

  test("project audit runs the real report path and writes docs/audit/<date>-project-audit.md", async () => {
    const root = tree()
    const roadmapBefore = readFileSync(join(root, "docs", "roadmap.json"), "utf-8")
    const result = await runAuditOrchestrator(options(root, { domains: ["project"] }), {
      gitText: git(),
      runWorkflow: async () => workflow(),
    })
    const expected = orchestratorReportPath(root, DATE, "project")
    expect(result.exitCode).toBe(0)
    expect(result.domains.map((domain) => domain.id)).toEqual(["project"])
    expect(result.reports.project).toBe(expected)
    expect(existsSync(expected)).toBe(true)
    const markdown = readFileSync(expected, "utf-8")
    // The shared release renderer is the one renderer: the artifact is a real
    // project-audit document, not a parallel-universe summary.
    expect(markdown).toContain("project audit report")
    expect(markdown).toContain("quality-ratchet/as-any")
    expect(readFileSync(join(root, "docs", "roadmap.json"), "utf-8")).toBe(roadmapBefore)
  })

  test("the project domain hands the model only to the report runner", async () => {
    const root = tree()
    let seen: unknown
    let seenModel: unknown
    const agent = { analyze: async () => ({}) } as never
    await runAuditOrchestrator(options(root, { domains: ["project"] }), {
      gitText: git(),
      semanticAgent: agent,
      semanticModel: "fixture/model",
      runFullReport: async (_options, deps) => {
        seen = deps?.semanticAgent
        seenModel = deps?.semanticModel
        return reports()
      },
    } as AuditOrchestratorDeps)
    expect(seen).toBe(agent)
    expect(seenModel).toBe("fixture/model")
    expect(createProjectAuditDomain().llm).toBe(true)
  })

  test("completion audit is 0 LLM even when a model is injected that would throw", async () => {
    const root = tree()
    // Two recorded batch-review runs: the aggregate must read both, not one.
    const dir = join(root, ".nocowboy", "review-quality")
    mkdirSync(dir, { recursive: true })
    const approved = (item: string) => ({
      kind: "verdict",
      version: 1,
      at: "2026-01-02T00:00:00.000Z",
      item,
      verdict: "APPROVED",
      reviewer_model: "reviewer-a",
      author_model: "author-a",
      reviewed_tree: "tree",
      required_checks: [],
      high_risk: [],
      sampled: item === "item-1",
      sample_reasons: item === "item-1" ? ["every-n"] : [],
      sample_every: 5,
      precision_threshold: 0.8,
    })
    writeFileSync(join(dir, "run-a.jsonl"), JSON.stringify(approved("item-1")) + "\n")
    writeFileSync(
      join(dir, "run-b.jsonl"),
      JSON.stringify({ ...approved("item-2"), verdict: "REJECTED" }) + "\n",
    )

    let modelCalls = 0
    const agent = {
      analyze: async () => {
        modelCalls += 1
        throw new Error("a completion audit must never call a model")
      },
      usage: () => ({ calls: 1, costUsd: 99 }),
    }
    const calls = { scan: 0, roadmap: 0 }
    const result = await runAuditOrchestrator(options(root, { domains: ["completion"] }), {
      gitText: git(),
      semanticAgent: agent,
      runWorkflow: async () => {
        calls.scan += 1
        return workflow([], 0)
      },
      runRoadmapAudit: async () => {
        calls.roadmap += 1
        return auditRun({ promoted: ["item-1"] })
      },
    })
    expect(calls).toEqual({ scan: 1, roadmap: 1 })
    expect(modelCalls).toBe(0)
    expect(result.exitCode).toBe(0)
    const domain = result.domains[0]!
    expect(domain.llmCalls).toBe(0)
    expect(domain.usage).toEqual({ tokens: 0, costUsd: 0 })
    const markdown = readFileSync(result.reports.completion!, "utf-8")
    expect(markdown).toContain("completion audit report")
    expect(markdown).toContain("0-LLM `completion-audit`")
    expect(markdown).toContain("## Review verdicts (aggregated, no new LLM pass)")
    expect(markdown).toContain("run-a, run-b")
    expect(markdown).toContain("## Roadmap verification and promotion")
    expect(markdown).toContain("Promoted to done: item-1")
    expect(createCompletionAuditDomain().llm).toBe(false)
  })

  test("a failing scan runs no roadmap verifier and promotes nothing", async () => {
    const root = tree()
    let roadmapCalls = 0
    const result = await runAuditOrchestrator(options(root, { domains: ["completion"] }), {
      gitText: git(),
      runWorkflow: async () => workflow([finding()], 1),
      runRoadmapAudit: async () => {
        roadmapCalls += 1
        return auditRun()
      },
    })
    expect(roadmapCalls).toBe(0)
    expect(result.exitCode).toBe(1)
    const markdown = readFileSync(result.reports.completion!, "utf-8")
    expect(markdown).toContain("quality-ratchet/as-any")
    expect(markdown).not.toContain("Roadmap verification and promotion")
    expect(markdown).not.toContain("Promoted to done")
  })
})

describe("batch-review aggregation", () => {
  function verdictEvent(item: string, verdict: "APPROVED" | "REJECTED", sampled: boolean): Record<string, unknown> {
    return {
      kind: "verdict",
      version: 1,
      at: "2026-01-02T00:00:00.000Z",
      item,
      verdict,
      reviewer_model: "reviewer-a",
      author_model: "author-a",
      reviewed_tree: "tree",
      required_checks: [],
      high_risk: [],
      sampled,
      sample_reasons: sampled ? ["every-n"] : [],
      sample_every: 5,
      precision_threshold: 0.8,
    }
  }

  function escapedEvent(item: string): Record<string, unknown> {
    return {
      kind: "escaped",
      version: 1,
      at: "2026-01-02T00:00:00.000Z",
      item,
      source: "batch-review",
      finding: "missed",
    }
  }

  test("sums the verdicts of every run instead of one", () => {
    const root = tree()
    const dir = join(root, ".nocowboy", "review-quality")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "run-a.jsonl"),
      [verdictEvent("item-1", "APPROVED", true), verdictEvent("item-2", "APPROVED", false), escapedEvent("item-1")]
        .map((event) => JSON.stringify(event))
        .join("\n") + "\n",
    )
    writeFileSync(join(dir, "run-b.jsonl"), JSON.stringify(verdictEvent("item-3", "REJECTED", false)) + "\n")
    const aggregate = aggregateBatchReview(root)
    expect(aggregate.runIds).toEqual(["run-a", "run-b"])
    expect(aggregate.runs).toBe(2)
    expect(aggregate.verdicts).toBe(3)
    expect(aggregate.approved).toBe(2)
    expect(aggregate.rejected).toBe(1)
    expect(aggregate.accepted).toBe(2)
    expect(aggregate.sampled).toBe(1)
    expect(aggregate.escaped).toBe(1)
    expect(aggregate.precision).toBeNull()
    const review = toAuditReportReview(aggregate)!
    expect(review.run).toBe("run-a, run-b")
    expect(review.verdicts).toBe(3)
    expect(review.precision).toBeNull()
    expect(review.belowThreshold).toBe(false)
  })

  test("a missing store is an empty aggregate, not an error", () => {
    expect(aggregateBatchReview(tree())).toEqual(EMPTY_BATCH)
    expect(toAuditReportReview(EMPTY_BATCH)).toBeUndefined()
  })
})

describe("the shared budget", () => {
  test("stops scheduling once a cap is crossed instead of hanging", async () => {
    const root = tree()
    const ran: string[] = []
    const result = await runAuditOrchestrator(
      options(root, { domains: ["project", "completion"], concurrency: 1, budget: { maxTokens: 100 } }),
      {
        gitText: git(),
        domains: {
          project: fakeDomain("project", async () => {
            ran.push("project")
            return { status: "completed", ok: true, usage: { tokens: 500 }, markdown: "# project\n" }
          }),
          completion: fakeDomain("completion", async () => {
            ran.push("completion")
            return { status: "completed", ok: true, markdown: "# completion\n" }
          }),
        },
      },
    )
    expect(ran).toEqual(["project"])
    expect(result.stoppedBy).toBe("tokens")
    expect(result.domains.map((domain) => domain.status)).toEqual(["completed", "skipped"])
    expect(result.domains[1]!.error).toContain("budget exhausted")
    expect(result.exitCode).toBe(2)
    expect(result.ok).toBe(false)
    // The completed domain still produces its honest artifact.
    expect(existsSync(result.reports.project!)).toBe(true)
  })

  test("a spent wall clock aborts in-flight work and reports the stop", async () => {
    const root = tree()
    const started = Date.now()
    const result = await runAuditOrchestrator(options(root, { domains: ["project"], budget: { maxDurationMs: 15 } }), {
      gitText: git(),
      domains: {
        project: fakeDomain("project", async (context) => {
          await new Promise<void>((resolve) => {
            context.signal.addEventListener("abort", () => resolve(), { once: true })
          })
          return { status: "budget", ok: false, error: "stopped by the wall-clock budget" }
        }),
      },
    })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(result.stoppedBy).toBe("time")
    expect(result.domains[0]!.status).toBe("budget")
    expect(result.exitCode).toBe(2)
    expect(result.reports.project).toBeUndefined()
  })

  test("a negative cap is refused without running a domain", async () => {
    const root = tree()
    const result = await runAuditOrchestrator(options(root, { budget: { maxTokens: -1 } }), { gitText: git() })
    expect(result.exitCode).toBe(2)
    expect(result.error).toContain("non-negative")
  })

  test("charges tokens and cost from both domains against one budget", async () => {
    const root = tree()
    const result = await runAuditOrchestrator(
      options(root, { domains: ["project", "completion"], concurrency: 1, budget: { maxCostUsd: 1 } }),
      {
        gitText: git(),
        domains: {
          project: fakeDomain("project", async () => ({
            status: "completed",
            ok: true,
            usage: { tokens: 10, costUsd: 0.6 },
            markdown: "# p\n",
          })),
          completion: fakeDomain("completion", async () => ({
            status: "completed",
            ok: true,
            usage: { costUsd: 0.6 },
            markdown: "# c\n",
          })),
        },
      },
    )
    expect(result.domains.map((domain) => domain.status)).toEqual(["completed", "completed"])
    expect(result.budget.costUsdUsed).toBeCloseTo(1.2)
    // The spend is over the cap, so the run cannot claim a complete verdict.
    expect(result.stoppedBy).toBe("cost")
    expect(result.exitCode).toBe(2)
  })
})

describe("cancellation", () => {
  test("a cancelled domain writes nothing and leaves the previous report intact", async () => {
    const root = tree()
    const path = orchestratorReportPath(root, DATE, "project")
    mkdirSync(join(root, "docs", "audit"), { recursive: true })
    writeFileSync(path, "# previous report\n")
    const controller = new AbortController()
    const started = deferred()
    const pending = runAuditOrchestrator(options(root, { domains: ["project"], signal: controller.signal }), {
      gitText: git(),
      domains: {
        project: fakeDomain("project", async (context) => {
          started.resolve()
          await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }))
          // Even if the domain renders something, a cancelled run must not write it.
          return { status: "cancelled", ok: false, markdown: "# half-written garbage\n" }
        }),
      },
    })
    await started.promise
    controller.abort()
    const result = await pending
    expect(result.cancelled).toBe(true)
    expect(result.domains[0]!.status).toBe("cancelled")
    expect(result.exitCode).toBe(2)
    expect(readFileSync(path, "utf-8")).toBe("# previous report\n")
    expect(readdirSync(join(root, "docs", "audit")).filter((name) => name.endsWith(".tmp"))).toEqual([])
  })

  test("a domain that finishes after the cancel is not written either", async () => {
    const root = tree()
    const controller = new AbortController()
    const result = await runAuditOrchestrator(options(root, { domains: ["project"], signal: controller.signal }), {
      gitText: git(),
      domains: {
        project: fakeDomain("project", async () => {
          controller.abort()
          return { status: "completed", ok: true, markdown: "# late\n" }
        }),
      },
    })
    expect(result.domains[0]!.status).toBe("cancelled")
    expect(result.reports.project).toBeUndefined()
    expect(existsSync(orchestratorReportPath(root, DATE, "project"))).toBe(false)
  })

  test("an already-aborted signal starts no domain", async () => {
    const root = tree()
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const result = await runAuditOrchestrator(options(root, { domains: ["project"], signal: controller.signal }), {
      gitText: git(),
      domains: {
        project: fakeDomain("project", async () => {
          calls += 1
          return { status: "completed", ok: true }
        }),
      },
    })
    expect(calls).toBe(0)
    expect(result.cancelled).toBe(true)
    expect(result.domains[0]!.status).toBe("cancelled")
    expect(result.exitCode).toBe(2)
  })
})

describe("resumption", () => {
  test("resumes a completed domain on an unchanged tree and re-runs it when the tree moves", async () => {
    const root = tree()
    let calls = 0
    const checkpointPath = join(root, ".nocowboy", "audit", "orchestrator-state.json")
    const domain = fakeDomain("project", async (): Promise<AuditDomainOutcome> => {
      calls += 1
      return { status: "completed", ok: true, markdown: "# project\n" }
    })
    const run = (head: string) =>
      runAuditOrchestrator(options(root, { domains: ["project"], resume: true, checkpointPath }), {
        gitText: git(head),
        domains: { project: domain },
      })

    const first = await run("head-1")
    expect(first.domains[0]!.status).toBe("completed")
    expect(calls).toBe(1)
    expect(existsSync(checkpointPath)).toBe(true)

    const second = await run("head-1")
    expect(second.domains[0]!.status).toBe("resumed")
    expect(second.domains[0]!.ok).toBe(true)
    expect(second.domains[0]!.report).toBe(orchestratorReportPath(root, DATE, "project"))
    expect(calls).toBe(1)
    expect(second.exitCode).toBe(0)

    const third = await run("head-2")
    expect(third.domains[0]!.status).toBe("completed")
    expect(calls).toBe(2)
  })

  test("resume survives the artifact the run itself wrote on a real git tree", async () => {
    const root = gitRepo()
    let calls = 0
    const domain = fakeDomain("project", async () => {
      calls += 1
      return { status: "completed", ok: true, markdown: "# project\n" }
    })
    // No gitText seam: the real `git status` decides, which is the production path.
    const run = () =>
      runAuditOrchestrator({ root, date: DATE, domains: ["project"], resume: true }, { domains: { project: domain } })

    const first = await run()
    expect(first.domains[0]!.status).toBe("completed")
    expect(calls).toBe(1)
    expect(existsSync(orchestratorReportPath(root, DATE, "project"))).toBe(true)
    // The write really is visible to git: `?? docs/audit/` is exactly what made
    // a fingerprint captured before the write impossible to match afterwards.
    const status = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: root, stdout: "pipe" }).stdout.toString()
    expect(status).toContain("docs/audit/")

    const second = await run()
    expect(second.domains[0]!.status).toBe("resumed")
    expect(calls).toBe(1)
    expect(second.exitCode).toBe(0)

    // Sensitivity is not traded away: an unrelated source edit still invalidates.
    mkdirSync(join(root, "src"), { recursive: true })
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1\n")
    const third = await run()
    expect(third.domains[0]!.status).toBe("completed")
    expect(calls).toBe(2)
  })

  test("the status pathspec excludes the orchestrator's own outputs", () => {
    const seen: string[][] = []
    treeFingerprint(tree(), DATE, (args) => {
      seen.push([...args])
      return args[0] === "rev-parse" ? "head" : ""
    })
    const status = seen.find((args) => args[0] === "status")
    expect(status).toBeDefined()
    expect(status).toContain("--porcelain")
    expect(status).toContain(":(exclude)docs/audit")
    expect(status).toContain(":(exclude).nocowboy/audit")
  })

  test("a failed domain is not recorded, so the next run continues it", async () => {
    const root = tree()
    const checkpointPath = join(root, ".nocowboy", "audit", "orchestrator-state.json")
    let calls = 0
    const broken = fakeDomain("project", async () => {
      calls += 1
      throw new Error("boom")
    })
    const failed = await runAuditOrchestrator(options(root, { domains: ["project"], resume: true, checkpointPath }), {
      gitText: git(),
      domains: { project: broken },
    })
    expect(failed.domains[0]!.status).toBe("error")
    expect(failed.domains[0]!.error).toContain("boom")
    expect(failed.exitCode).toBe(1)
    // A domain that never finished has nothing to record: the checkpoint is
    // absent (or empty), so a later run cannot mistake a crash for a completion.
    expect(existsSync(checkpointPath)).toBe(false)

    const working = fakeDomain("project", async () => {
      calls += 1
      return { status: "completed", ok: true, markdown: "# project\n" }
    })
    const resumed = await runAuditOrchestrator(options(root, { domains: ["project"], resume: true, checkpointPath }), {
      gitText: git(),
      domains: { project: working },
    })
    expect(resumed.domains[0]!.status).toBe("completed")
    expect(calls).toBe(2)
  })

  test("a checkpoint from another root is ignored", async () => {
    const one = tree()
    const two = tree()
    const checkpointPath = join(one, "state.json")
    writeFileSync(
      checkpointPath,
      JSON.stringify({
        version: 1,
        root: two,
        domains: {
          project: { fingerprint: "x", at: "2026-01-02T00:00:00Z", usage: { tokens: 0, costUsd: 0 }, llmCalls: 0 },
        },
      }),
    )
    let calls = 0
    const result = await runAuditOrchestrator(options(one, { domains: ["project"], resume: true, checkpointPath }), {
      gitText: git(),
      domains: {
        project: fakeDomain("project", async () => {
          calls += 1
          return { status: "completed", ok: true, markdown: "# p\n" }
        }),
      },
    })
    expect(calls).toBe(1)
    expect(result.domains[0]!.status).toBe("completed")
  })

  test("the fingerprint covers HEAD, the working tree and the date", () => {
    const root = tree()
    expect(treeFingerprint(root, DATE, git("head-1"))).toBe(treeFingerprint(root, DATE, git("head-1")))
    expect(treeFingerprint(root, DATE, git("head-1"))).not.toBe(treeFingerprint(root, DATE, git("head-2")))
    expect(treeFingerprint(root, DATE, git("head-1"))).not.toBe(
      treeFingerprint(root, DATE, git("head-1", " M src/a.ts")),
    )
    expect(treeFingerprint(root, DATE, git("head-1"))).not.toBe(treeFingerprint(root, "2026-01-03", git("head-1")))
  })
})

describe("the roadmap section", () => {
  test("states the promoted and returned ids without inventing a verdict", () => {
    const section = renderRoadmapSection(auditRun({ promoted: ["a", "b"], returned: ["c"] }))
    expect(section.heading).toBe("Roadmap verification and promotion")
    expect(section.lines).toContain("- Promoted to done: a, b")
    expect(section.lines).toContain("- Failed the audit (rework, stays merged): c")
  })
})

describe("orchestrator output", () => {
  test("names every domain, its verdict, its report and the LLM count", async () => {
    const root = tree()
    const result = await runAuditOrchestrator(options(root, { domains: ["completion"] }), {
      gitText: git(),
      runWorkflow: async () => workflow([], 0),
      runRoadmapAudit: async () => auditRun({ promoted: ["item-1"] }),
    })
    const text = formatAuditOrchestratorResult(result)
    expect(text).toContain("Audit orchestrator: PASS (exit 0)")
    expect(text).toContain("completion: completed")
    expect(text).toContain("llm calls: 0")
    expect(text).toContain("budget:")
  })

  test("a missing deterministic date is a reported failure, not a throw", async () => {
    const root = tree()
    const result = await runAuditOrchestrator({ root, domains: ["project"], resume: false, checkpointPath: null }, {
      gitText: () => undefined,
    })
    expect(result.exitCode).toBe(2)
    expect(result.error).toContain("deterministic date")
  })
})
