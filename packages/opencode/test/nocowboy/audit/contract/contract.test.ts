import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { isAuditFinding } from "@/nocowboy/audit/finding"
import { CORE_RULES, coreRegistry } from "@/nocowboy/audit/registry"
import {
  CONTRACT_RULES,
  CONTRACT_RULE_IDS,
  renderContractAuditText,
  runContractAudit,
} from "@/nocowboy/audit/rules/contract"
import {
  CONTRACT_ALLOWLIST,
  createAllowlist,
  validateAllowlist,
  type ContractAllowlistEntry,
} from "@/nocowboy/audit/contract/allowlist"
import { detectTaskDrift } from "@/nocowboy/audit/contract/task-drift"

const FIXTURES = join(import.meta.dir, "fixtures")
const REPO = join(import.meta.dir, "../../../../../..")

/**
 * The real project's NUTAUSIK board. `.nutausik/` is gitignored, so a linked
 * worktree (where every roadmap verify directive runs) starts a fresh database
 * while the project's task history stays in the main checkout. Reading the
 * empty worktree database would make the drift rule vacuous — a green run that
 * proves nothing. Resolve the main checkout through git; fall back to the
 * audited root when git cannot answer or it is already the main checkout.
 */
function taskBoardRoot(root: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
    stdout: "pipe",
    stderr: "ignore",
  })
  if (result.exitCode !== 0) return root
  const common = result.stdout.toString().trim()
  return common ? dirname(common) : root
}

function fixture(...parts: string[]) {
  return join(FIXTURES, ...parts)
}

function findingsFor(root: string, ruleId: string, options?: Parameters<typeof runContractAudit>[1]) {
  return runContractAudit(root, options).findings.filter((finding) => finding.ruleId === ruleId)
}

const taskDbRoots: string[] = []
const scratchRoots: string[] = []

afterEach(() => {
  for (const root of [...taskDbRoots.splice(0), ...scratchRoots.splice(0)]) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A throwaway project root whose only contract source is docs/roadmap.json. */
function withRoadmapVerify(verify: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), "contract-roadmap-"))
  scratchRoots.push(root)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(
    join(root, "docs", "roadmap.json"),
    JSON.stringify({
      versions: [{ tag: "v1.0.0" }],
      features: [{ id: "cwd-command", title: "cwd command", status: "merged", verify }],
    }),
  )
  return root
}

/** Materialize an empty file (and its parent directories) inside a scratch root. */
function writeScratchFile(root: string, path: string): void {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, "")
}

interface FixtureTask {
  slug: string
  feature_id: string | null
  kind: string
  status: string
  /** ISO completion moment; omitted for a task that was never completed. */
  completed_at?: string | null
}

/**
 * Copy a roadmap fixture and materialize its `tasks.json` into the SQLite
 * database the drift rule reads. The fixture stays reviewable JSON; the binary
 * DB is created only for the duration of the test.
 */
function withTaskDatabase(name: string): string {
  const source = fixture("roadmap", name)
  const root = mkdtempSync(join(tmpdir(), "contract-task-drift-"))
  taskDbRoots.push(root)
  cpSync(join(source, "docs"), join(root, "docs"), { recursive: true })
  mkdirSync(join(root, ".nutausik"), { recursive: true })
  const db = new Database(join(root, ".nutausik", "nutausik.db"))
  try {
    db.exec(`CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      feature_id TEXT,
      kind TEXT NOT NULL DEFAULT 'internal',
      status TEXT NOT NULL,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    )`)
    const tasks = JSON.parse(readFileSync(join(source, "tasks.json"), "utf-8")) as FixtureTask[]
    const insert = db.prepare(
      "INSERT INTO tasks (slug, feature_id, kind, status, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    tasks.forEach((task, index) => {
      insert.run(
        task.slug,
        task.feature_id,
        task.kind,
        task.status,
        `2026-01-01T00:00:${String(index).padStart(2, "0")}Z`,
        task.completed_at ?? null,
      )
    })
  } finally {
    db.close()
  }
  return root
}

describe("contract rules are registered append-only", () => {
  test("every contract rule is in CORE_RULES and the core registry validates", () => {
    const ids = new Set(CORE_RULES.map((rule) => rule.id))
    for (const rule of CONTRACT_RULES) expect(ids.has(rule.id)).toBe(true)
    expect(CORE_RULES.filter((rule) => rule.id.startsWith("contract/"))).toHaveLength(CONTRACT_RULES.length)
    expect(coreRegistry().size).toBe(CORE_RULES.length)
  })
})

describe("contract/tool-permission", () => {
  test("a tool without permission, a permission without a tool and a tool without a handler are findings", () => {
    const result = runContractAudit(fixture("tools", "drift"))
    const findings = findingsFor(fixture("tools", "drift"), CONTRACT_RULE_IDS.toolPermission)
    const messages = findings.map((finding) => finding.message)

    expect(findings).toHaveLength(3)
    expect(messages.some((message) => message.includes("tool `beta` declares no permission binding"))).toBe(true)
    expect(messages.some((message) => message.includes("permission entry `gamma` has no registered tool"))).toBe(true)
    expect(messages.some((message) => message.includes("tool `beta` is registered without an execute handler"))).toBe(
      true,
    )
    expect(result.findings.every((finding) => isAuditFinding(finding))).toBe(true)
    // Two defects on the same tool stay distinct: the symbol discriminates them.
    expect(new Set(findings.map((finding) => finding.id)).size).toBe(3)
  })

  test("a complete tool/permission/handler registry is clean", () => {
    const result = runContractAudit(fixture("tools", "clean"))
    expect(result.findings).toEqual([])
    expect(result.coverage.tools).toBe(1)
    expect(result.coverage.permissions).toBe(1)
  })
})

describe("contract/event-subscriber", () => {
  test("emit without a subscriber and a subscriber without an emit are findings", () => {
    const findings = findingsFor(fixture("events", "drift"), CONTRACT_RULE_IDS.eventSubscriber)
    const emitted = findings.filter((finding) => finding.message.includes("is published with no subscriber"))
    const subscribed = findings.filter((finding) => finding.message.includes("nothing publishes it"))

    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.message).toContain("session.idle")
    expect(subscribed).toHaveLength(1)
    expect(subscribed[0]!.message).toContain("session.ghost")
  })

  test("a matched emit/subscriber pair is clean", () => {
    expect(runContractAudit(fixture("events", "clean")).findings).toEqual([])
  })

  test("a global subscribeAll sink is a subscriber for every event", () => {
    const result = runContractAudit(fixture("events", "global-sink"))
    expect(result.findings).toEqual([])
    expect(result.coverage.globalEventSubscribers).toHaveLength(1)
  })

  test("a justified allowlist entry suppresses exactly its target", () => {
    const allowlist: ContractAllowlistEntry[] = [
      {
        ruleId: CONTRACT_RULE_IDS.eventSubscriber,
        target: "session.idle",
        justification: "Consumed by an external SSE listener outside this repository.",
      },
    ]
    const result = runContractAudit(fixture("events", "drift"), { allowlist })
    expect(result.findings.filter((finding) => finding.message.includes("session.idle"))).toEqual([])
    // The unrelated subscriber finding stays: the allowlist is targeted, not a mute.
    expect(result.findings.filter((finding) => finding.message.includes("session.ghost"))).toHaveLength(1)
    expect(result.coverage.allowed).toHaveLength(1)
  })

  test("allowlist entries require a written justification", () => {
    expect(
      validateAllowlist([{ ruleId: CONTRACT_RULE_IDS.eventSubscriber, target: "x", justification: "" }]),
    ).not.toEqual([])
    expect(
      validateAllowlist([{ ruleId: CONTRACT_RULE_IDS.eventSubscriber, target: "x", justification: "too short" }]),
    ).not.toEqual([])
    expect(() => createAllowlist([{ ruleId: "r", target: "t", justification: "" }])).toThrow(
      "invalid contract allowlist",
    )
    expect(validateAllowlist(CONTRACT_ALLOWLIST)).toEqual([])
  })
})

describe("contract/command-registry", () => {
  test("a command entry without a file and a command file without an entry are findings", () => {
    const findings = findingsFor(fixture("commands", "drift"), CONTRACT_RULE_IDS.commandRegistry)
    const missing = findings.filter((finding) => finding.message.includes("MissingCommand"))
    const orphan = findings.filter((finding) => finding.message.includes("OrphanCommand"))

    expect(missing).toHaveLength(1)
    expect(missing[0]!.message).toContain("points at a missing file")
    expect(orphan).toHaveLength(1)
    expect(orphan[0]!.message).toContain("registry never imports it")
    expect(orphan[0]!.path).toBe("src/cli/cmd/orphan.ts")
  })

  test("a command registry whose entries all resolve is clean", () => {
    expect(runContractAudit(fixture("commands", "clean")).findings).toEqual([])
  })

  test("alias-imported command entries resolve through the tsconfig alias", () => {
    expect(runContractAudit(fixture("commands", "alias-clean")).findings).toEqual([])
  })

  test("an alias-imported command entry with no file is a finding", () => {
    const findings = findingsFor(fixture("commands", "alias-drift"), CONTRACT_RULE_IDS.commandRegistry)
    const missing = findings.filter((finding) => finding.message.includes("MissingCommand"))

    expect(missing).toHaveLength(1)
    expect(missing[0]!.message).toContain("points at a missing file")
    expect(missing[0]!.message).toContain("@/nocowboy/cli/cmd/missing")
    expect(findings.some((finding) => finding.message.includes("OrphanCommand"))).toBe(true)
  })

  test("a skill entry without a file and a skill file without an entry are findings", () => {
    const findings = findingsFor(fixture("skills", "drift"), CONTRACT_RULE_IDS.commandRegistry)
    const missing = findings.filter((finding) => finding.message.includes("imports a missing content file"))
    const orphan = findings.filter((finding) => finding.message.includes("not registered in BUILTIN_SKILLS"))

    expect(missing).toHaveLength(1)
    expect(missing[0]!.message).toContain("`missing`")
    expect(orphan).toHaveLength(1)
    expect(orphan[0]!.path).toBe("src/skills/orphan.md")
  })

  test("a skill registry whose entries all resolve is clean", () => {
    expect(runContractAudit(fixture("skills", "clean")).findings).toEqual([])
  })
})

describe("contract/roadmap-verify", () => {
  test("the 2026-11-06 hole — a merged item with verify: [] — is caught", () => {
    const findings = findingsFor(fixture("roadmap", "incident-2026-11-06"), CONTRACT_RULE_IDS.roadmapVerify)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("silent-promotion")
    expect(findings[0]!.message).toContain("no runnable verify directive")
    expect(findings[0]!.severity).toBe("critical")
    expect(findings[0]!.path).toBe("docs/roadmap.json")
  })

  test("verify directives pointing at missing commands and files are findings, planned items are not", () => {
    const result = runContractAudit(fixture("roadmap", "missing-target"))
    const missing = findingsFor(fixture("roadmap", "missing-target"), CONTRACT_RULE_IDS.roadmapVerify)

    expect(missing).toHaveLength(2)
    expect(missing.some((finding) => finding.message.includes("scripts/missing.ts"))).toBe(true)
    expect(missing.some((finding) => finding.message.includes("docs/does-not-exist.md"))).toBe(true)
    expect(result.findings.some((finding) => finding.message.includes("planned-empty"))).toBe(false)
  })

  test("a runnable verify (object and legacy string forms) is clean", () => {
    const result = runContractAudit(fixture("roadmap", "clean"))
    expect(result.findings).toEqual([])
    expect(result.coverage.roadmapFeatures).toBe(2)
  })

  test("--cwd <dir> resolves a later relative path against that directory", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "bun run --cwd packages/nutausik test --run tests/unit/backend/task-link.test.ts" },
    ])
    writeScratchFile(root, "packages/nutausik/tests/unit/backend/task-link.test.ts")

    expect(runContractAudit(root).findings).toEqual([])
  })

  test("--cwd <dir> with a missing test file is a finding", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "bun run --cwd packages/nutausik test --run tests/unit/backend/task-link.test.ts" },
    ])
    mkdirSync(join(root, "packages/nutausik"), { recursive: true })

    const findings = findingsFor(root, CONTRACT_RULE_IDS.roadmapVerify)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("script not found: tests/unit/backend/task-link.test.ts")
  })

  test("--cwd <dir> validates the directory itself", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "bun run --cwd packages/absent test missing.test.ts" },
    ])

    const findings = findingsFor(root, CONTRACT_RULE_IDS.roadmapVerify)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("directory not found: packages/absent")
  })

  test("--cwd=<dir> resolves a later relative path against that directory", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "bun run --cwd=packages/nutausik test --run tests/unit/backend/task-link.test.ts" },
    ])
    writeScratchFile(root, "packages/nutausik/tests/unit/backend/task-link.test.ts")

    expect(runContractAudit(root).findings).toEqual([])
  })

  test("cd <dir> still resolves later relative paths", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "cd packages/nutausik && bun test tests/unit/backend/task-link.test.ts" },
    ])
    writeScratchFile(root, "packages/nutausik/tests/unit/backend/task-link.test.ts")

    expect(runContractAudit(root).findings).toEqual([])
  })

  test("cd <dir> with a missing file is still a finding", () => {
    const root = withRoadmapVerify([
      { type: "cmd", command: "cd packages/nutausik && bun test tests/unit/backend/task-link.test.ts" },
    ])
    mkdirSync(join(root, "packages/nutausik"), { recursive: true })

    const findings = findingsFor(root, CONTRACT_RULE_IDS.roadmapVerify)
    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("script not found: tests/unit/backend/task-link.test.ts")
  })
})

describe("contract/roadmap-task-drift", () => {
  test("in_progress without a live task, task done without merge and two tasks for one feature are findings", () => {
    const root = withTaskDatabase("task-drift")
    const findings = findingsFor(root, CONTRACT_RULE_IDS.roadmapTaskDrift)
    const messages = findings.map((finding) => finding.message)

    // done-unmerged is both "no live task" and "task done before merge": the
    // two facts are independently actionable, so both are reported.
    expect(findings).toHaveLength(4)
    expect(messages.some((message) => message.includes("no live NUTAUSIK task") && message.includes("no-task"))).toBe(true)
    expect(
      messages.some(
        (message) =>
          message.includes("roadmap-done-unmerged") && message.includes("is done, but roadmap item `done-unmerged` is not merged"),
      ),
    ).toBe(true)
    expect(messages.some((message) => message.includes("2 NUTAUSIK tasks share roadmap item `two-tasks`"))).toBe(true)
    expect(findings.some((finding) => finding.severity === "warning")).toBe(true)
    expect(findings.some((finding) => finding.severity === "error")).toBe(true)
  })

  test("a project that has not adopted task linking reports no drift", () => {
    const feature = {
      id: "legacy-in-progress",
      status: "in_progress",
      path: "docs/roadmap.json",
      line: 1,
      reopenedAt: null,
    }
    expect(
      detectTaskDrift([feature], [
        { slug: "chore", featureId: null, kind: "internal", status: "done", completedAt: null },
      ]),
    ).toEqual([])
  })

  test("items a failed verification returned to in_progress are a work queue, not drift", () => {
    const root = withTaskDatabase("task-drift-reopened")
    const findings = findingsFor(root, CONTRACT_RULE_IDS.roadmapTaskDrift)
    const messages = findings.map((finding) => finding.message)

    // Two findings only: the guard must keep working on genuine drift.
    expect(findings).toHaveLength(2)
    // The rejected attempt is history the roadmap already records, and a queued
    // item claims no execution: neither is a contract defect.
    expect(messages.some((message) => message.includes("reopened-failed-attempt"))).toBe(false)
    expect(messages.some((message) => message.includes("reopened-queued"))).toBe(false)
    // Completed again after the reopen and never merged: still the second board.
    expect(messages.some((message) => message.includes("task `roadmap-reopened-recompleted` is done"))).toBe(true)
    // An item nobody returned was never in the queue: still a claim with no executor.
    expect(messages.some((message) => message.includes("`never-verified-in-progress` is in_progress with no live"))).toBe(
      true,
    )
  })

  test("a roadmap whose items have exactly one live task and no done-before-merge is clean", () => {
    const root = withTaskDatabase("task-drift-clean")
    expect(runContractAudit(root).findings).toEqual([])
    expect(runContractAudit(root).coverage.tasks).toBe(3)
  })
})

describe("per-language adapters", () => {
  test("a FastAPI POST route without a body schema is a finding; a GET route needs none", () => {
    const findings = findingsFor(fixture("python", "drift"), CONTRACT_RULE_IDS.pythonRouteWithoutSchema)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("create_item")
    expect(findings[0]!.language).toBe("python")
  })

  test("a FastAPI route with a model parameter is clean", () => {
    expect(runContractAudit(fixture("python", "clean")).findings).toEqual([])
  })

  test("a Go handler no routing call names is a finding", () => {
    const findings = findingsFor(fixture("go", "drift"), CONTRACT_RULE_IDS.goHandlerNotRegistered)

    expect(findings).toHaveLength(1)
    expect(findings[0]!.message).toContain("handleOrphan")
    expect(findings[0]!.language).toBe("go")
  })

  test("a registered Go handler is clean", () => {
    expect(runContractAudit(fixture("go", "clean")).findings).toEqual([])
  })

  test("missing local references in every supported manifest are findings", () => {
    const findings = findingsFor(fixture("manifests", "drift"), CONTRACT_RULE_IDS.manifestMissingLocalTarget)

    expect(findings).toHaveLength(9)
    expect(new Set(findings.map((finding) => finding.path))).toEqual(
      new Set([
        "package.json",
        "pyproject.toml",
        "go.mod",
        "Cargo.toml",
        "pom.xml",
        "build.gradle",
        "composer.json",
        "Gemfile",
        "app.csproj",
      ]),
    )
    expect(new Set(findings.map((finding) => finding.language))).toEqual(
      new Set(["typescript", "python", "go", "rust", "java", "php", "ruby", "csharp"]),
    )
  })

  test("manifest references that resolve are clean", () => {
    expect(runContractAudit(fixture("manifests", "clean")).findings).toEqual([])
  })
})

describe("real repository regression", () => {
  test("the real repository has no contract-drift findings and a calibrated allowlist", () => {
    const board = taskBoardRoot(REPO)
    const result = runContractAudit(REPO, { taskRoot: board })
    // A board that exists but reads as empty is not a clean board: it means the
    // scan never saw the project's tasks, which is how this regression passed
    // vacuously in a worktree. A clone without `.nutausik/` has no board at all.
    if (existsSync(join(board, ".nutausik", "nutausik.db"))) expect(result.coverage.tasks).toBeGreaterThan(0)

    // Pin the exact true finding set: nothing. A new finding must be a
    // deliberate contract decision, not a scanner false positive.
    expect(result.findings).toEqual([])

    // The false positives the reviewer caught must not come back.
    const rendered = result.findings.map((finding) => `${finding.ruleId} ${finding.path} ${finding.message}`).join("\n")
    for (const name of [
      "write",
      "bash",
      "todowrite",
      "question",
      "repo_clone",
      "repo_overview",
      "agent_manager",
      "TuiThreadCommand",
      "AttachCommand",
    ]) {
      expect(rendered).not.toContain(name)
    }

    // Every allowlist entry suppresses exactly one real finding, and every
    // suppressed finding has an entry: no dead entries, no blanket wildcard.
    expect(result.coverage.allowed).toHaveLength(CONTRACT_ALLOWLIST.length)
    expect(new Set(result.coverage.allowed).size).toBe(CONTRACT_ALLOWLIST.length)

    // Only the dynamic tool id remains unresolved; comments and template text
    // are no longer scanned as registrations.
    expect(result.coverage.unresolved).toHaveLength(1)
    expect(result.coverage.unresolved[0]).toContain("ShellID.ToolID")
  })
})

describe("fixture coverage", () => {
  test("every registered contract rule is exercised by at least one drift fixture", () => {
    const driftFixtures = [
      fixture("tools", "drift"),
      fixture("events", "drift"),
      fixture("commands", "drift"),
      fixture("commands", "alias-drift"),
      fixture("skills", "drift"),
      fixture("roadmap", "incident-2026-11-06"),
      fixture("roadmap", "missing-target"),
      withTaskDatabase("task-drift"),
      withTaskDatabase("task-drift-reopened"),
      fixture("python", "drift"),
      fixture("go", "drift"),
      fixture("manifests", "drift"),
    ]
    const observed = new Set(driftFixtures.flatMap((root) => runContractAudit(root).findings.map((f) => f.ruleId)))
    for (const rule of CONTRACT_RULES) expect(observed.has(rule.id)).toBe(true)
  })

  test("every clean fixture stays clean, so each rule has a clean counterpart", () => {
    const cleanFixtures = [
      fixture("tools", "clean"),
      fixture("events", "clean"),
      fixture("events", "global-sink"),
      fixture("commands", "clean"),
      fixture("commands", "alias-clean"),
      fixture("skills", "clean"),
      fixture("roadmap", "clean"),
      withTaskDatabase("task-drift-clean"),
      fixture("python", "clean"),
      fixture("go", "clean"),
      fixture("manifests", "clean"),
    ]
    const observed = cleanFixtures.flatMap((root) => runContractAudit(root).findings)
    expect(observed).toEqual([])
  })

  test("the text renderer reports every finding line", () => {
    const result = runContractAudit(fixture("tools", "drift"))
    const text = renderContractAuditText(result)
    for (const finding of result.findings) expect(text).toContain(finding.ruleId)
  })
})
