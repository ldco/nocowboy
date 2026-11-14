// Roadmap item ↔ NUTAUSIK task: one link, no second board.
//
// These tests run the real NUTAUSIK handler in-process (the same tool the MCP
// server exposes) against a temp project database, so "idempotent" is proven by
// a row count, not by a mock call count.

import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  closeLinkedTask,
  closeTasksForFinishedFeatures,
  ensureLinkedTask,
  reopenLinkedTask,
  type TaskLinkSender,
} from "@/nocowboy/roadmap/task-link"
import { roadmapWork } from "@/nocowboy/roadmap/work"
import { start } from "@/nocowboy/roadmap/task-worktree"
import { detectTaskDrift, type TaskLinkFact } from "@/nocowboy/audit/contract/task-drift"
import { toolHandler } from "../../../../nutausik/src/mcp/handlers"

const roots: string[] = []
const FIXTURES = join(import.meta.dir, "..", "audit", "contract", "fixtures", "roadmap")

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
  return new TextDecoder().decode(result.stdout).trim()
}

function tmpRepo(features: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-task-link-"))
  roots.push(root)
  git(root, "init", "-b", "main")
  git(root, "config", "user.email", "test@example.com")
  git(root, "config", "user.name", "Test")
  mkdirSync(join(root, "docs"), { recursive: true })
  mkdirSync(join(root, ".nutausik"), { recursive: true })
  writeFileSync(join(root, ".gitignore"), ".nocowboy/\n.nutausik/\n")
  writeFileSync(join(root, "README.md"), "seed\n")
  writeFileSync(join(root, "docs", "roadmap.json"), JSON.stringify({ versions: [], features }, null, 2) + "\n")
  git(root, "add", "-A")
  git(root, "commit", "-m", "seed")
  return root
}

/** The real NUTAUSIK MCP handler, bound to the temp project. */
function inProcessLink(root: string): TaskLinkSender {
  return async (name, args) => {
    try {
      return { ok: true, text: await toolHandler(name, { ...args, projectDir: root }) }
    } catch (error) {
      return {
        ok: false,
        status: "available",
        error: { code: "rpc", message: error instanceof Error ? error.message : String(error) },
      }
    }
  }
}

function linkedRows(root: string, featureId: string): Array<{ slug: string; kind: string; status: string }> {
  const db = new Database(join(root, ".nutausik", "nutausik.db"), { readonly: true })
  try {
    return db
      .query("SELECT slug, kind, status FROM tasks WHERE feature_id = ?")
      .all(featureId) as Array<{ slug: string; kind: string; status: string }>
  } finally {
    db.close()
  }
}

const FEATURE = {
  id: "item-1",
  title: "Linked item",
  status: "in_progress",
  // A runnable directive: start warns (not blocks) when an item has none.
  verify: ["bun test x"],
  acceptance_criteria: [{ check: "the link works", verify: "bun test x", critical: true }],
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("auto-link on roadmap worktree start", () => {
  test("start creates exactly one linked task and a repeat start reuses it", async () => {
    const root = tmpRepo([FEATURE])
    const send = inProcessLink(root)

    const first = await start({ root, id: "item-1", taskLink: send })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.created).toBe(true)
    expect(first.task?.slug).toBe("roadmap-item-1")
    expect(first.task?.created).toBe(true)
    expect(linkedRows(root, "item-1")).toHaveLength(1)

    const second = await start({ root, id: "item-1", taskLink: send })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.created).toBe(false)
    expect(second.task?.slug).toBe(first.task?.slug)
    expect(second.task?.created).toBe(false)

    const rows = linkedRows(root, "item-1")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.kind).toBe("product")
  })

  test("nocowboy roadmap work <id> is idempotent", async () => {
    const root = tmpRepo([FEATURE])
    const send = inProcessLink(root)

    const first = await roadmapWork({ root, id: "item-1", taskLink: send })
    const second = await roadmapWork({ root, id: "item-1", taskLink: send })

    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.created).toBe(false)
    expect(second.task?.slug).toBe(first.task?.slug)
    expect(linkedRows(root, "item-1")).toHaveLength(1)
  })

  test("start warns when the item has no runnable verify directive", async () => {
    const root = tmpRepo([{ ...FEATURE, verify: undefined }])
    const result = await start({ root, id: "item-1" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Not a refusal — finish will refuse, so the worker must author the proof.
    expect((result.warnings ?? []).join("\n")).toContain("has no runnable verify directive")
  })

  test("a project without .nutausik is not forced into a task", async () => {
    const root = tmpRepo([FEATURE])
    rmSync(join(root, ".nutausik"), { recursive: true, force: true })
    const result = await start({ root, id: "item-1" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.task).toBeUndefined()
    expect(result.warnings).toBeUndefined()
  })
})

describe("promotion closes the linked task", () => {
  test("closeLinkedTask moves the feature's active task to done", async () => {
    const root = tmpRepo([FEATURE])
    const send = inProcessLink(root)
    const linked = await ensureLinkedTask({ root, featureId: "item-1", start: true, send })
    expect(linked.ok && !linked.skipped).toBe(true)
    if (!linked.ok || linked.skipped) return
    expect(linked.task.status).toBe("active")

    const closed = await closeLinkedTask({ root, featureId: "item-1", send })
    expect(closed.ok).toBe(true)
    expect(closed.closed).toEqual([linked.task.slug])
    expect(linkedRows(root, "item-1").map((row) => row.status)).toEqual(["done"])

    // Idempotent: nothing left active, nothing to close twice.
    const again = await closeLinkedTask({ root, featureId: "item-1", send })
    expect(again.ok).toBe(true)
    expect(again.closed).toEqual([])
  })

  test("reopenLinkedTask returns a done task to active when the feature regresses", async () => {
    const root = tmpRepo([FEATURE])
    const send = inProcessLink(root)
    const linked = await ensureLinkedTask({ root, featureId: "item-1", start: true, send })
    if (!linked.ok || linked.skipped) return
    await closeLinkedTask({ root, featureId: "item-1", send })

    const reopened = await reopenLinkedTask({ root, featureId: "item-1", send })
    expect(reopened.ok).toBe(true)
    expect(linkedRows(root, "item-1").map((row) => row.status)).toEqual(["active"])
  })

  test("closeTasksForFinishedFeatures closes only tasks whose feature is done", async () => {
    const root = tmpRepo([
      FEATURE,
      {
        id: "item-2",
        title: "Still worked",
        status: "in_progress",
        acceptance_criteria: [{ check: "still works", verify: "bun test y", critical: true }],
      },
    ])
    const send = inProcessLink(root)
    await ensureLinkedTask({ root, featureId: "item-1", start: true, send })
    await ensureLinkedTask({ root, featureId: "item-2", start: true, send })

    const result = await closeTasksForFinishedFeatures({
      root,
      doneFeatures: new Set(["item-1"]),
      send,
    })
    expect(result.ok).toBe(true)
    expect(result.closed).toEqual(["roadmap-item-1"])
    expect(result.kept).toEqual(["roadmap-item-2"])
    expect(linkedRows(root, "item-1").map((row) => row.status)).toEqual(["done"])
    expect(linkedRows(root, "item-2").map((row) => row.status)).toEqual(["active"])
  })
})

describe("task_start(feature=<slug>) is idempotent (MCP)", () => {
  test("creates the linked task once, starts it, and reuses it on a repeat call", async () => {
    const root = tmpRepo([FEATURE])

    const first = JSON.parse(
      (await toolHandler("nutausik_task_start", { feature: "item-1", projectDir: root })) as string,
    ) as { slug: string; created: boolean; started: boolean; status: string; featureId: string }
    const second = JSON.parse(
      (await toolHandler("nutausik_task_start", { feature: "item-1", projectDir: root })) as string,
    ) as { slug: string; created: boolean; started: boolean; status: string; featureId: string }

    expect(first.created).toBe(true)
    expect(first.started).toBe(true)
    expect(first.status).toBe("active")
    expect(first.featureId).toBe("item-1")
    expect(second.created).toBe(false)
    expect(second.started).toBe(false)
    expect(second.slug).toBe(first.slug)
    expect(linkedRows(root, "item-1")).toHaveLength(1)
  })
})

describe("drift fixtures", () => {
  function facts(name: string): {
    features: Array<{ id: string; status: string; path: string; line: number; reopenedAt: string | null }>
    tasks: TaskLinkFact[]
  } {
    const dir = join(FIXTURES, name)
    const roadmap = JSON.parse(readFileSync(join(dir, "docs", "roadmap.json"), "utf-8")) as {
      features: Array<{ id: string; status: string; remediation?: { at?: string }; review?: { failed_at?: string } }>
    }
    const tasks = JSON.parse(readFileSync(join(dir, "tasks.json"), "utf-8")) as Array<{
      slug: string
      feature_id: string | null
      kind: string
      status: string
      completed_at?: string | null
    }>
    return {
      features: roadmap.features.map((feature, index) => ({
        id: feature.id,
        status: feature.status,
        path: "docs/roadmap.json",
        line: index + 1,
        reopenedAt: feature.remediation?.at ?? feature.review?.failed_at ?? null,
      })),
      tasks: tasks.map((task) => ({
        slug: task.slug,
        featureId: task.feature_id,
        kind: task.kind,
        status: task.status,
        completedAt: task.completed_at ?? null,
      })),
    }
  }

  test("the three drift classes are findings", () => {
    const fixture = facts("task-drift")
    const findings = detectTaskDrift(fixture.features, fixture.tasks)
    const kinds = findings.map((finding) => finding.kind)

    expect(kinds).toContain("roadmap-without-task")
    expect(kinds).toContain("task-done-without-merge")
    expect(kinds).toContain("duplicate-tasks")
    expect(findings).toHaveLength(4)
  })

  test("a done task whose feature is archived as done is settled history", () => {
    // The active plan is empty once work ships; the item lives in
    // docs/roadmap-finished.json. A `done` task there agrees with the roadmap.
    const tasks: TaskLinkFact[] = [
      { slug: "roadmap-archived", featureId: "archived-feature", kind: "internal", status: "done", completedAt: null },
    ]
    expect(detectTaskDrift([], tasks, [{ id: "archived-feature", status: "done" }])).toEqual([])
    // An abandoned or removed item is not a merge: the task still claims work
    // the roadmap deliberately dropped.
    expect(detectTaskDrift([], tasks, [{ id: "archived-feature", status: "abandoned" }])).toHaveLength(1)
    // Without the archive record the item is simply unknown — drift.
    expect(detectTaskDrift([], tasks)).toHaveLength(1)
  })

  test("a correctly linked roadmap has no drift", () => {
    const fixture = facts("task-drift-clean")
    expect(detectTaskDrift(fixture.features, fixture.tasks)).toEqual([])
  })
})
